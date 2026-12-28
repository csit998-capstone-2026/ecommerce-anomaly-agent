/** Paired ledger review. This file does not import any other evaluation or generator. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import {
  METRIC_UNITS, type Cause, type DiagnosticControls, type DiagnosisCase,
  type Metric, type Observation, type Verification,
} from '../src/domain/contracts.ts';

const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const controls = {
  off: { availability: false, weekday: false, phase: false },
  on: { availability: true, weekday: true, phase: true },
} as const satisfies Record<string, DiagnosticControls>;
const reference = {
  A: null, B: 'conversion_decline', C: 'conversion_decline', D: 'conversion_decline',
  E: 'stockout', F: null, G: 'conversion_decline', H: 'conversion_decline', I: null, J: null,
} as const satisfies Record<string, Cause | null>;
type Family = keyof typeof reference;
type Method = keyof typeof controls;
const families = Object.keys(reference) as Family[];
const scales = [12, 16, 20, 24, 28, 36, 48, 60, 72, 88, 104, 128];
const weekdayFactors = [1, 1.07, 0.94, 1.10, 1, 0.96, 0.98];
const metrics = Object.keys(METRIC_UNITS) as Metric[];
const DAY = 86_400_000;

function ledger(family: Family, k: number) {
  const calendar = family === 'E' || family === 'F';
  const offset = family === 'E' ? 0 : family === 'F' ? -1 : k % 7;
  const start = Date.UTC(2025, 1, 1) + (42 * k + offset) * DAY;
  const gap = k % 2 ? 7 : 0;
  const period = family === 'E' ? 7 : family === 'F' ? 4 : 8 + k % 3;
  const before = k < 6 ? 14 : 21;
  const date = (day: number) => new Date(start + day * DAY).toISOString().slice(0, 10);
  const scope: DiagnosisCase = {
    schemaVersion: 1, caseId: 'ref-' + hash('table:v1/' + k + '/' + family).slice(0, 14),
    storeId: 'store', skuId: 'sku',
    baselineWindow: { start: date(-before - gap), end: date(-1 - gap) },
    anomalyWindow: { start: date(0), end: date(period - 1) },
  };
  const rows: Observation[] = [];
  for (let day = -before - gap; day < period; day++) {
    if (day < 0 && day >= -gap) continue;
    const weekday = (new Date(start + day * DAY).getUTCDay() + 6) % 7;
    const usual = Math.round(scales[k] * weekdayFactors[weekday]);
    const orders = calendar && weekday >= 5 ? Math.max(1, Math.round(usual / 4)) : usual;
    const line: Record<Metric, number | null> = {
      paid_orders: orders, visitors: orders * [9, 16, 24, 28][k % 4], units_sold: orders * 3,
      stock_on_hand: 12 * scales[k], price: 49 + 3 * k, promotion_active: 0,
    };
    if (day >= 0) {
      const partialPay = ['C', 'D', 'G', 'H'].includes(family) && !(family === 'H' && day === 2);
      const zeroPay = (['A', 'B'].includes(family) && day < 3) ||
        (['C', 'D'].includes(family) && day === 7);
      const shortage = (family === 'E' && day >= 2 && day <= 4) ||
        (['G', 'H', 'J'].includes(family) && (day === 4 || day === 5));
      const basketChange = family === 'I' || family === 'J';
      if (basketChange) line.visitors = line.visitors! * [2, 2, 3, 3][k % 4];
      if (partialPay) line.paid_orders = Math.ceil(orders * (k % 2 ? 0.5 : 0.4));
      if (zeroPay || shortage) line.paid_orders = 0;
      if (shortage) line.stock_on_hand = 0;
      if (zeroPay && (family === 'A' || family === 'C')) line.stock_on_hand = null;
      line.units_sold = line.paid_orders! * (basketChange ? 1 : 3);
    }
    for (const metric of metrics) {
      const value = line[metric];
      rows.push({
        schemaVersion: 1, caseId: scope.caseId, storeId: scope.storeId, skuId: scope.skuId,
        observationId: 'row-' + rows.length, source: 'daily', metric, value, unit: METRIC_UNITS[metric],
        status: value === null ? 'missing' : 'ok', observedDate: date(day),
        sourceUpdatedAt: value === null ? null : date(day) + 'T23:30:00Z',
        fetchedAt: date(day + 1) + 'T01:00:00Z',
      });
    }
  }
  return { template: k, family, scope, rows };
}

export function buildLedgers() {
  return scales.flatMap((_, k) => families.map(family => ledger(family, k)));
}

interface Output {
  status: Verification['status'] | 'error';
  top: Cause | null;
  initial: Cause | null;
  later: Cause | null;
}

export function score(family: Family, prediction: Output) {
  const expected = reference[family];
  const issued = prediction.status === 'supported';
  const error = prediction.status === 'error';
  const first = prediction.initial ?? prediction.top;
  const validFirst = issued && first === prediction.top && first !== null && first === expected;
  const ordered = validFirst && (family === 'G' || family === 'H') &&
    prediction.initial === expected && prediction.later === 'stockout';
  const correct = !error && (issued ? validFirst && (!prediction.later || ordered) : expected === null);
  const validDescriptiveLater = !prediction.later || (family === 'J' && prediction.later === 'stockout');
  const descriptive = correct || (!error && (
    (family === 'C' && !issued) ||
    (issued && family === 'F' && first === 'traffic_decline' && !prediction.later) ||
    (issued && (family === 'I' || family === 'J') && first === 'conversion_decline' && validDescriptiveLater)
  ));
  return {
    correct, descriptive, ordered, issued, error,
    wrongStrong: issued && !correct, falseAbstention: !issued && !error && expected !== null,
    correctDeferral: !issued && !error && expected === null,
  };
}

async function predict(scope: DiagnosisCase, rows: Observation[], method: Method) {
  const queries: Metric[] = [];
  try {
    const result = await diagnoseWithTools({ ...scope, baselineWindow: { ...scope.baselineWindow },
      anomalyWindow: { ...scope.anomalyWindow } }, {
      queryMetric(metric) {
        queries.push(metric);
        return rows.filter(row => row.caseId === scope.caseId && row.storeId === scope.storeId &&
          row.skuId === scope.skuId && row.metric === metric).map(row => ({ ...row }));
      },
    }, { diagnosticControls: { ...controls[method] }, maxFollowUpQueries: 4,
      maxRepairRounds: 1, useOnsetFollowUp: true, synthetic: true });
    const v = result.verification;
    return {
      status: v.status, reason: v.reason, queries,
      top: result.ranking[0]?.cause ?? null, initial: v.initialCause ?? null, later: v.laterCause ?? null,
      ranking: result.ranking.map(item => ({ cause: item.cause, score: item.score })),
      signals: result.evidence.map(e => ({ cause: e.cause, polarity: e.polarity,
        eventDay: e.eventDay, salesDropDay: e.salesDropDay, note: e.explanation })),
    };
  } catch (err) {
    return {
      status: 'error' as const, reason: err instanceof Error ? err.message : String(err), queries,
      top: null, initial: null, later: null, ranking: [], signals: [],
    };
  }
}

async function runOne(input: ReturnType<typeof ledger>) {
  const { scope, rows, template, family } = input;
  const off = await predict(scope, rows, 'off');
  const on = await predict(scope, rows, 'on');
  return {
    caseId: scope.caseId, family, template, expected: reference[family],
    off: { ...off, ...score(family, off) }, on: { ...on, ...score(family, on) },
  };
}
type Row = Awaited<ReturnType<typeof runOne>>;

function summarize(rows: Row[], method: Method) {
  const outcomes = rows.map(row => row[method]);
  const supportable = rows.filter(row => row.expected !== null).length;
  const queries = outcomes.reduce((sum, r) => sum + r.queries.length, 0);
  return {
    cases: rows.length, supportable, deferCases: rows.length - supportable,
    correct: outcomes.filter(r => r.correct).length, correctDeferrals: outcomes.filter(r => r.correctDeferral).length,
    issued: outcomes.filter(r => r.issued).length, wrongStrong: outcomes.filter(r => r.wrongStrong).length,
    falseAbstentions: outcomes.filter(r => r.falseAbstention).length, errors: outcomes.filter(r => r.error).length,
    ordered: outcomes.filter(r => r.ordered).length, queries, meanQueries: queries / rows.length,
    descriptiveCorrect: outcomes.filter(r => r.descriptive).length,
  };
}

function paired(rows: Row[]) {
  const ids = (condition: (row: Row) => boolean) => rows.filter(condition).map(r => r.caseId);
  const wins = ids(r => !r.off.correct && r.on.correct);
  const losses = ids(r => r.off.correct && !r.on.correct);
  return {
    wins: wins.length, losses: losses.length, ties: rows.length - wins.length - losses.length,
    winIds: wins, lossIds: losses,
    newWrongStrong: ids(r => r.on.wrongStrong && !r.off.wrongStrong),
    newAbstentions: ids(r => r.on.falseAbstention && !r.off.falseAbstention),
    onFailures: ids(r => !r.on.correct), offFailures: ids(r => !r.off.correct),
  };
}

async function fingerprint() {
  const files = ['src/agent/diagnose.ts', 'src/algorithms/ranking.ts',
    'src/algorithms/verification.ts', 'src/domain/contracts.ts', 'eval/independent-review.ts'];
  const result: Record<string, string> = {};
  for (const file of files) result[file] = hash(await readFile(new URL('../' + file, import.meta.url)));
  return result;
}

export async function runReview() {
  const source = await fingerprint();
  const plan = await readFile(new URL('../docs/independent-review.md', import.meta.url), 'utf8');
  const ledgers = buildLedgers();
  const cases: Row[] = [];
  for (const input of ledgers) cases.push(await runOne(input));
  const summary = { off: summarize(cases, 'off'), on: summarize(cases, 'on') };
  const byFamily = families.map(family => {
    const subset = cases.filter(row => row.family === family);
    return { family, off: summarize(subset, 'off'), on: summarize(subset, 'on') };
  });
  const byContrast = ['AB', 'CD', 'GH'].map(pair => {
    const both = (method: Method) => scales.filter((_, template) =>
      [...pair].every(key => cases.find(row => row.template === template && row.family === key)?.[method].correct)).length;
    return { pair, templates: scales.length, off: both('off'), on: both('on') };
  });
  const provenance = {
    synthetic: true, node: process.version, source,
    sourcesStableDuringRun: JSON.stringify(source) === JSON.stringify(await fingerprint()),
    planSha256: hash(plan.split('<!-- REVIEW_PLAN_END -->')[0]),
    inputsSha256: hash(JSON.stringify(ledgers.map(l => [l.scope, l.rows]))),
    referencesSha256: hash(JSON.stringify(ledgers.map(l => [l.scope.caseId, l.family, reference[l.family]]))),
    predictionsSha256: hash(JSON.stringify(cases)),
  };
  return { provenance, controls, summary, paired: paired(cases), byFamily, byContrast, cases };
}

if (import.meta.main) {
  const result = await runReview();
  const archive = new URL('./results/independent-review-first.json', import.meta.url);
  await mkdir(new URL('./results/', import.meta.url), { recursive: true });
  try {
    await writeFile(archive, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    console.log('Saved first independent ledger review.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const first = JSON.parse(await readFile(archive, 'utf8'));
    console.log('First archive preserved. Matching fingerprints:',
      Object.fromEntries(['planSha256', 'inputsSha256', 'referencesSha256', 'predictionsSha256']
        .map(k => [k, first.provenance[k] === result.provenance[k as keyof typeof result.provenance]])));
  }
  console.log(JSON.stringify(result.summary, null, 2));
  if (result.summary.on.errors + result.summary.off.errors || !result.provenance.sourcesStableDuringRun) {
    process.exitCode = 1;
  }
}
