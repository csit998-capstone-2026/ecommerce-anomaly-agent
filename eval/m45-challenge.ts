/** Exploratory controls for mock-v1. Run from the project with node eval/m45-challenge.ts. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { rankCauses } from '../src/algorithms/ranking.ts';
import { verifyConclusion } from '../src/algorithms/verification.ts';
import { createJsonReadOnlyTools, validateBusinessDataset, type BusinessDataset } from '../src/data/json-tools.ts';
import type { Cause, Metric, RankedHypothesis, Verification } from '../src/domain/contracts.ts';
import { fixedOrderResult, fixedRuleCandidates, pairedBootstrapDifferences } from './modules-4-5.ts';
import { sourceSnapshot } from './source-snapshot.ts';

type Label = { caseId: string; decisionSupported: boolean; causes: Cause[] };
type Onsets = Partial<Record<Cause, string>>;
type Annotation = { caseId: string; family: string; causeOnsetDays: Onsets };
type Decision = {
  status: Exclude<Verification['status'], 'needs_data'>;
  cause: Cause | null;
  queries: number;
  metrics?: Metric[];
};
const root = fileURLToPath(new URL('../', import.meta.url));
const maxQueries = 6;
const priority: Cause[] = ['stockout', 'traffic_decline', 'price_or_promotion_change', 'conversion_decline'];
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export async function loadFrozenCommerce(dir = join(root, 'data/mock-v1/files')) {
  const raw = await readFile(join(dir, 'manifest.json'));
  const manifest = JSON.parse(raw.toString());
  if (manifest.version !== 'mock-v1' || manifest.synthetic !== true) throw new Error('Expected synthetic mock-v1');
  async function load<T>(kind: string): Promise<T[]> {
    const name = 'evaluation/commerce.' + kind + '.json';
    const bytes = await readFile(join(dir, name));
    if (sha(bytes) !== manifest.sha256[name]) throw new Error('Changed input ' + name);
    const values = JSON.parse(bytes.toString());
    if (!Array.isArray(values) || values.length !== manifest.counts.evaluation.commerce) {
      throw new Error('Unexpected case count in ' + name);
    }
    return values;
  }
  return {
    inputs: await load<BusinessDataset>('inputs'), labels: await load<Label>('labels'),
    annotations: await load<Annotation>('annotations'), manifestSha256: sha(raw), seed: manifest.seed,
  };
}

/** Event onset is simulated timing, never a claim of business causality. */
export function chronologicalPair(causes: readonly Cause[], onsets: Onsets): Cause[] | null {
  if (causes.length !== 2) return null;
  for (const cause of causes) {
    const day = onsets[cause];
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
        new Date(day).toISOString().slice(0, 10) !== day) throw new Error('Missing or invalid onset for ' + cause);
  }
  const [a,b] = causes as readonly [Cause, Cause];
  if (onsets[a] === onsets[b]) return null;
  return onsets[a]! < onsets[b]! ? [a,b] : [b,a];
}

export function supportedCandidates(ranking: Pick<RankedHypothesis, 'cause'|'score'|'supportEvidenceIds'>[]) {
  return ranking.slice(0, 2).filter(c => c.score > 0 && c.supportEvidenceIds.length > 0).map(c => c.cause);
}

/** Reuse the fixed rules on each day vs the original baseline. Only promote the earliest
 * qualifying candidate. Keep the remaining candidates in the same transparent priority order. */
function firstHit(d: BusinessDataset, candidates: Cause[]) {
  const days = [...new Set(d.observations.filter(o => o.observedDate >= d.diagnosisCase.anomalyWindow.start)
    .map(o => o.observedDate))].sort();
  for (const day of days) {
    const observations = d.observations.filter(o =>
      o.observedDate <= d.diagnosisCase.baselineWindow.end || o.observedDate === day);
    const hit = fixedRuleCandidates(d, observations);
    const first = candidates.find(c => hit.includes(c));
    if (first) return [first, ...candidates.filter(c => c !== first)].slice(0, 2);
  }
  return candidates.slice(0, 2);
}

function rankControls(d: BusinessDataset) {
  const fixed = fixedRuleCandidates(d, d.observations);
  const upstream = priority.filter(c => fixed.includes(c));
  const full = rankCauses(d.diagnosisCase, d.observations).ranking;
  const noTime = rankCauses(d.diagnosisCase, d.observations, { useTemporal: false }).ranking;
  const top = (rows: RankedHypothesis[]) => rows.slice(0, 2).map(c => c.cause);
  return {
    ranking: {
      fixed: fixed.slice(0, 2), upstreamFirst: upstream.slice(0, 2),
      onsetThenPriority: firstHit(d, upstream), withoutTemporal: top(noTime),
      full: top(full), positiveOnly: supportedCandidates(full),
    },
    fullScores: Object.fromEntries(full.map(c => [c.cause, c.score])),
  };
}

function decision(status: Verification['status'], cause: Cause | undefined, metrics: Metric[]): Decision {
  return { status: status === 'needs_data' ? 'insufficient' : status,
    cause: cause ?? null, queries: metrics.length, metrics };
}

/** Fixed branch order. Allow the identical sales screen to spend the identical per-case
 * budget first. JSON is immutable, so a re-read costs one query and replaces (never duplicates) rows. */
function sharedSales(d: BusinessDataset, retryOnly: boolean): Decision {
  const metrics: Metric[] = ['units_sold', 'visitors'];
  const order: Metric[] = ['stock_on_hand', 'paid_orders', 'price', 'promotion_active'];
  for (;;) {
    const rows = [...new Set(metrics)].flatMap(m => d.observations.filter(o => o.metric === m));
    const { ranking, evidence } = rankCauses(d.diagnosisCase, rows);
    const check = verifyConclusion(d.diagnosisCase, rows, evidence, ranking, metrics);
    const mustRetry = check.salesGap === 'stale' || check.salesGap === 'conflict';
    const share = retryOnly ? mustRetry : !!check.salesGap;
    const next = share ? check.nextQuery?.metric : order.find(m => !metrics.includes(m));
    if (check.status !== 'needs_data' || metrics.length >= maxQueries || !next ||
        metrics.filter(m => m === next).length >= 2) return decision(check.status, ranking[0]?.cause, metrics);
    metrics.push(next);
  }
}

// Deliberately no label/annotation parameters or case-family lookups on this path.
async function predict(d: BusinessDataset) {
  const controls = rankControls(d);
  const fixed = fixedOrderResult(d, maxQueries);
  const original: Decision = { status: fixed.status === 'needs_data' ? 'insufficient' : fixed.status,
    cause: fixed.cause ?? null, queries: fixed.queryCount };
  const agent = await diagnoseWithTools(d.diagnosisCase, createJsonReadOnlyTools(d),
    { maxFollowUpQueries: maxQueries - 2, maxRepairRounds: 0 });
  return {
    ...controls,
    decisions: {
      fixed: original, fixedSalesRetry: sharedSales(d, true), fixedSalesGate: sharedSales(d, false),
      targeted: decision(agent.verification.status, agent.ranking[0]?.cause, agent.queriedMetrics),
    },
    agentReason: agent.verification.reason,
    agentPositiveCandidates: supportedCandidates(agent.ranking),
  };
}

type ChallengeRow = Awaited<ReturnType<typeof predict>> & {
  caseId: string; family: string; label: Label; orderedCauses: Cause[] | null;
};
type RankMethod = keyof ChallengeRow['ranking'];
type QueryMethod = keyof ChallengeRow['decisions'];
const count = (rows: ChallengeRow[], match: (row: ChallengeRow) => boolean) => rows.filter(match).length;
const sum = (values: number[]) => values.reduce((a,b) => a + b, 0);

function rankSummary(rows: ChallengeRow[], method: RankMethod) {
  const known = rows.filter(r => r.label.decisionSupported);
  const single = known.filter(r => r.label.causes.length === 1);
  const mixed = known.filter(r => r.label.causes.length === 2);
  const ordered = mixed.filter(r => r.orderedCauses !== null);
  const hits = (row: ChallengeRow) => row.label.causes.filter(c => row.ranking[method].includes(c)).length;
  const first = (row: ChallengeRow) => row.ranking[method][0] === row.orderedCauses![0];
  return {
    singleTop1: count(single, r => r.ranking[method][0] === r.label.causes[0]),
    mixedTop2: sum(mixed.map(hits)), bothFound: count(mixed, r => hits(r) === 2),
    mixedFirst: count(ordered, first), bothOrdered: count(ordered, r => first(r) && hits(r) === 2),
  };
}

function decisionSummary(rows: ChallengeRow[], method: QueryMethod) {
  const asserted = (r: ChallengeRow) => r.decisions[method].status === 'supported';
  const correct = (r: ChallengeRow) => asserted(r)
    ? r.label.decisionSupported && r.label.causes.some(c => c === r.decisions[method].cause)
    : !r.label.decisionSupported;
  const calls = (r: ChallengeRow) => r.decisions[method].queries;
  return {
    correct: count(rows, correct),
    unsafe: count(rows, r => asserted(r) && !correct(r)),
    falseAbstentions: count(rows, r => !asserted(r) && r.label.decisionSupported),
    mixedFirst: count(rows, r => !!r.orderedCauses && asserted(r) && r.orderedCauses[0] === r.decisions[method].cause),
    queries: sum(rows.map(calls)),
    queriesOnSupportedLabels: sum(rows.filter(r => r.label.decisionSupported).map(calls)),
    queriesOnInsufficientLabels: sum(rows.filter(r => !r.label.decisionSupported).map(calls)),
    failedCaseIds: rows.filter(r => !correct(r)).map(r => r.caseId),
  };
}

/** Negative deltas mean the targeted branch made fewer successful calls. */
function queryComparison(rows: ChallengeRow[], method: QueryMethod) {
  const control = rows.map(r => r.decisions[method].queries);
  const targeted = rows.map(r => r.decisions.targeted.queries);
  const delta = (r: ChallengeRow) => r.decisions.targeted.queries - r.decisions[method].queries;
  const totalDifference = sum(rows.map(delta));
  const byFamily = Object.fromEntries([...new Set(rows.map(r => r.family))].sort().map(family => {
    const group = rows.filter(r => r.family === family);
    return [family, { cases: group.length, difference: sum(group.map(delta)) }] as const;
  }));
  const leaveOneOut = Object.values(byFamily).map(group => totalDifference - group.difference);
  return {
    fewer: count(rows, r => delta(r) < 0), same: count(rows, r => delta(r) === 0),
    more: count(rows, r => delta(r) > 0), totalDifference,
    perCaseDifference95: rows.length >= 2 ? pairedBootstrapDifferences(control, targeted) : null,
    excludingOneFamilyRange: leaveOneOut.length > 1 ? [Math.min(...leaveOneOut), Math.max(...leaveOneOut)] : null,
    byFamily,
  };
}

export async function runChallenge(inputs: BusinessDataset[], labels: Label[], annotations: Annotation[]) {
  if (!inputs.length) throw new Error('Expected a non-empty case set');
  const expected = new Set(inputs.map(d => validateBusinessDataset(d).diagnosisCase.caseId));
  if (expected.size !== inputs.length) throw new Error('Duplicate commerce case ID');
  function index<T extends {caseId: string}>(rows: T[], kind: string) {
    const byId = new Map(rows.map(r => [r.caseId,r]));
    if (byId.size !== rows.length || byId.size !== expected.size || rows.some(r => !expected.has(r.caseId))) {
      throw new Error('Unmatched or duplicate ' + kind + ' ID');
    }
    return byId;
  }
  const labelsById = index(labels, 'label');
  const annotationsById = index(annotations, 'annotation');
  const cases: ChallengeRow[] = [];
  for (const input of inputs) {
    const { caseId } = input.diagnosisCase;
    const prediction = await predict(input);
    const label = labelsById.get(caseId)!;
    const annotation = annotationsById.get(caseId)!;
    if (typeof label.decisionSupported !== 'boolean' || !Array.isArray(label.causes) ||
        label.causes.length > 2 || label.decisionSupported !== (label.causes.length > 0) ||
        label.causes.some(c => !priority.includes(c)) || new Set(label.causes).size !== label.causes.length) {
      throw new Error('Invalid scripted label for ' + caseId);
    }
    const orderedCauses = chronologicalPair(label.causes, annotation.causeOnsetDays);
    cases.push({ caseId, family: annotation.family, label, orderedCauses, ...prediction });
  }
  const mixed = count(cases, r => r.label.causes.length === 2);
  return {
    caseCount: cases.length, maxQueries,
    counts: {
      single: count(cases, r => r.label.causes.length === 1), mixed, mixedLabels: 2 * mixed,
      orderedMixed: count(cases, r => !!r.orderedCauses), insufficient: count(cases, r => !r.label.decisionSupported),
    },
    module4: {
      fixed: rankSummary(cases, 'fixed'), upstreamFirst: rankSummary(cases, 'upstreamFirst'),
      onsetThenPriority: rankSummary(cases, 'onsetThenPriority'), withoutTemporal: rankSummary(cases, 'withoutTemporal'),
      full: rankSummary(cases, 'full'), positiveOnly: rankSummary(cases, 'positiveOnly'),
    },
    module5: {
      fixed: decisionSummary(cases, 'fixed'), fixedSalesRetry: decisionSummary(cases, 'fixedSalesRetry'),
      fixedSalesGate: decisionSummary(cases, 'fixedSalesGate'), targeted: decisionSummary(cases, 'targeted'),
    },
    pairedQueries: {
      fixed: queryComparison(cases, 'fixed'), fixedSalesRetry: queryComparison(cases, 'fixedSalesRetry'),
      fixedSalesGate: queryComparison(cases, 'fixedSalesGate'),
    },
    cases,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 2) throw new Error('Usage: node eval/m45-challenge.ts');
  const bundle = await loadFrozenCommerce();
  const result = {
    datasetVersion: 'mock-v1', seed: bundle.seed, synthetic: true, split: 'evaluation',
    exploratory: true, independenceVerified: false, labelSource: 'scripted scenarios',
    manifestSha256: bundle.manifestSha256, environment: { node: process.version, ...await sourceSnapshot() },
    ...await runChallenge(bundle.inputs, bundle.labels, bundle.annotations),
  };
  const directory = join(root, 'eval/results');
  await mkdir(directory, { recursive: true });
  const output = join(directory, 'm45-challenge.json');
  const tmp = output + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(tmp, JSON.stringify(result, null, 2) + '\n');
    await rename(tmp, output);
  } finally {
    await rm(tmp, { force: true });
  }
  console.log('Scored exploratory M4/M5 comparisons on ' + result.caseCount + ' synthetic cases. ' + output);
  console.table(result.module4);
  console.table(Object.fromEntries(Object.entries(result.module5).map(([name,{failedCaseIds, ...stats}]) => [name,stats])));
}
