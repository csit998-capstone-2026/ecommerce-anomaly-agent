import type { Cause, Metric, Observation } from '../../src/domain/contracts.ts';
import { average, comparePercent, quantity } from '../../src/algorithms/count-ratios.ts';
import { predatesObservedDay } from '../../src/algorithms/daily-observations.ts';
import { rankCauses } from '../../src/algorithms/ranking.ts';
import { evaluateSales } from '../../src/algorithms/sales-screen.ts';
import { checkRecords, collectEvents } from './events.ts';
import { dynamicWeights, fitTextWeight } from './weights.ts';
import type { HybridCandidate, M4Input, M4Options, M4Result, TextEvent } from './types.ts';

export type { M4Input, M4Options, M4Result, TextRecord, TextEvent, HybridCandidate, Review } from './types.ts';
export { createTextExtractor, type TextExtractor } from './extractor.ts';

const signals: Record<Cause, Metric[]> = {
  stockout: ['stock_on_hand'],
  traffic_decline: ['visitors'],
  conversion_decline: ['visitors', 'paid_orders'],
  price_or_promotion_change: ['price', 'promotion_active'],
};
const usable = (row: Observation) => row.status === 'ok' && row.value !== null && !predatesObservedDay(row);

/** Ranking v1 only emits an onset on dated evidence. Recover the same reference
 * from uncontested sales when the only dated evidence is a text record. */
function firstDrop(scope: M4Input['diagnosisCase'], rows: Observation[]) {
  const daily = new Map<string, number>();
  for (const row of rows) {
    if (row.metric === 'units_sold' && usable(row)) daily.set(row.observedDate, row.value!);
  }
  const weekday = (date: string) => new Date(date).getUTCDay();
  const baseline = [...daily].filter(([date]) => date <= scope.baselineWindow.end);
  const overall = average(baseline.map(([, value]) => quantity(value)));
  if (!overall?.n) return;
  const weekly = Array.from({ length: 7 }, (_, day) =>
    average(baseline.filter(([date]) => weekday(date) === day).map(([, value]) => quantity(value))));
  for (const day of [...daily.keys()].sort()) {
    if (day < scope.anomalyWindow.start) continue;
    const current = quantity(daily.get(day)!);
    const ref = weekly[weekday(day)];
    if (comparePercent(current, overall, 85) < 0 && (!ref || comparePercent(current, ref, 85) < 0)) return day;
  }
}

function textScore(events: TextEvent[]) {
  const votes = events.filter(e => !e.conflict);
  if (!votes.length) return { text: null, textQuality: 0 };
  const sources = new Set(votes.flatMap(e => e.references.map(ref => ref.source)));
  const sum = votes.reduce((total, e) => {
    const timing = e.timing === 'later' ? 0.2 : e.timing === 'unknown' ? 0.6 : 1;
    return total + (e.polarity === 'supports' ? 1 : -1) * timing;
  }, 0);
  // Repeated quotations are not independent corroboration.
  return { text: sum / votes.length, textQuality: Math.min(1, sources.size / 2) };
}

function reconcile(events: TextEvent[], numeric: number | null, rows: Observation[]) {
  const checks: HybridCandidate['checks'] = [];
  for (const event of events) {
    const metrics = signals[event.cause];
    const day = event.day;
    const readings = rows.filter(row => row.observedDate === day && metrics.includes(row.metric) && usable(row));
    const missing = metrics.filter(metric => !readings.some(row => row.metric === metric));
    const supports = event.polarity === 'supports';
    // For stock use the actual day, since a later stockout may coexist with a negative onset score.
    const disagrees = event.cause === 'stockout'
      ? readings.some(row => (row.value === 0) !== supports)
      : numeric !== null && numeric !== 0 && (numeric > 0) !== supports;
    if (events.some(e => e.day === day && e.polarity !== event.polarity)) {
      event.conflict = 'opposing_text';
    } else if (disagrees) {
      event.conflict = 'numeric_disagreement';
    }
    if (event.conflict) {
      if (!checks.some(c => c.day === day)) checks.push({ day, metrics: [...metrics], reason: event.conflict });
    } else if (missing.length) {
      checks.push({ day, metrics: missing, reason: 'missing_metric' });
    }
  }
  return checks;
}

/** Optional asynchronous M4 entry point. No queries, tool approvals or automatic network calls. */
export async function rankHybridCauses(input: M4Input, options: M4Options = {}): Promise<M4Result> {
  options.signal?.throwIfAborted();
  const { diagnosisCase: scope, observations } = input;
  const original = rankCauses(scope, observations);
  const records = checkRecords(scope, input.records ?? []);
  const { triggered } = evaluateSales(scope, observations, options.minSalesDeclineRatio);
  const onset = triggered ? original.evidence.find(e => e.salesDropDay)?.salesDropDay ??
    firstDrop(scope, observations) : undefined;
  const numericScale = Math.max(1, ...original.ranking.map(row => Math.abs(row.score)));
  const causes = original.ranking.map(row => row.cause);
  const fitted = causes.map(cause => fitTextWeight(cause, options));
  // Snapshot exactly the readings that may need a same-day check before awaiting the provider.
  const days = new Set([...records.values()].map(row => row.observedDate));
  const readings = observations.filter(row => days.has(row.observedDate)).map(row => ({ ...row }));
  const caseId = scope.caseId;
  const { events, ...audit } = await collectEvents(records, causes, onset, triggered === true, options);
  options.signal?.throwIfAborted();
  const ranking = original.ranking.map((row, i): HybridCandidate => {
    const { cause, missingMetrics, supportEvidenceIds, contradictionEvidenceIds } = row;
    const facts = original.evidence.filter(fact => fact.cause === cause);
    const numericQuality = facts.length ? facts.reduce((sum, fact) => sum + fact.quality, 0) / facts.length : 0;
    const numeric = numericQuality ? row.score / numericScale : null;
    const related = events.filter(event => event.cause === cause);
    const checks = reconcile(related, numeric, readings);
    const { text, textQuality } = textScore(related);
    const base = fitted[i]!;
    const { numericWeight, textWeight } = dynamicWeights(base.baseTextWeight, numericQuality, textQuality);
    const score = triggered && (numericWeight || textWeight)
      ? numericWeight * (numeric ?? 0) + textWeight * (text ?? 0) : null;
    return { cause, numeric, text, numericQuality, textQuality, ...base, numericWeight, textWeight,
      score, missingMetrics, supportEvidenceIds, contradictionEvidenceIds, events: related, checks };
  });
  // Preserve numeric tie order. A deferred hypothesis never outranks a measured negative score.
  ranking.sort((a, b) => (b.score ?? -2) - (a.score ?? -2));
  const [first, second] = ranking;
  const topTwoGap = first?.score != null && second?.score != null ? first.score - second.score : null;
  return { ...original, hybrid: { version: 1, caseId, ...audit, numericScale, ranking, topTwoGap,
    sales: triggered === null ? 'unverified' : triggered ? 'decline' : 'normal', ...(onset ? { onset } : {}) } };
}
