import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import type { BusinessDataset } from '../src/data/json-tools.ts';
import type { Cause, Metric, Observation, RankedHypothesis, Verification } from '../src/domain/contracts.ts';

export const seed = 2026122603;
export const profiles = 24;
export const scenarios = ['A','B','C','D','E','F','G','H','I','J','K','L'] as const;
type Scenario = (typeof scenarios)[number];
export type Decision = Cause | 'defer';
const primary: Record<Scenario, Decision> = {
  A: 'traffic_decline', B: 'price_or_promotion_change', C: 'price_or_promotion_change',
  D: 'conversion_decline', E: 'stockout', F: 'conversion_decline', G: 'traffic_decline',
  H: 'defer', I: 'defer', J: 'defer', K: 'conversion_decline', L: 'defer',
};
export interface Label {
  caseId: string;
  profile: number;
  scenario: Scenario;
  primary: Decision;
  secondary: Cause | null;
  dayD: string;
  dayL: string;
  restore: string;
}

function randomStream(initial: number) {
  let state = initial >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let n = state;
    n = Math.imul(n ^ (n >>> 15), n | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

const units: Record<Metric, string> = {
  units_sold:'items', paid_orders:'orders', visitors:'visitors',
  stock_on_hand:'items', price:'CNY', promotion_active:'flag',
};
const metrics = Object.keys(units) as Metric[];
const weekdays = [1.12, 0.94, 0.90, 0.97, 1.01, 1.22, 1.32]; // UTC Sunday first

function drawProfile(index: number) {
  const rng = randomStream(seed + 104729 * index);
  const pick = (low: number, high: number) => low + rng() * (high - low);
  const integer = (low: number, high: number) => Math.floor(pick(low, high + 1));
  const id = () => hash(String(rng())).slice(0, 16);
  const storeId = 'shop-' + id(), skuId = 'sku-' + id();
  const before = integer(2, 4) * 7, after = integer(13, 17);
  const origin = Date.UTC(2024, 0, 1) + integer(40, 670) * 86400000;
  const calendar = (offset: number) => new Date(origin + offset * 86400000);
  const date = (offset: number) => calendar(offset).toISOString().slice(0, 10);
  const d = integer(1, 2), l = d + integer(4, 5), restore = l + integer(3, 5);
  const level = integer(1200, 3000), rate = pick(0.08, 0.14), basket = pick(2.45, 3.8);
  const price = integer(59, 320), higherPrice = Math.round(price * pick(1.15, 1.26) * 100) / 100;
  const exposure = pick(0.58, 0.73), checkout = pick(0.49, 0.68);
  const smaller = pick(0.53, 0.65), joint = pick(0.67, 0.75);
  const seasonality = pick(0.55, 1);
  const gaps: Partial<Record<Metric, number>> = {
    visitors: integer(-before, -1), stock_on_hand: integer(-before, -1),
    promotion_active: integer(-before, -1), price: integer(l + 1, after - 1),
  };
  // Draw once. A measurement disappears in a masked twin without changing the other values.
  const days = Array.from({ length: before + after }, (_, i) => {
    const day = i - before;
    const weekday = weekdays[calendar(day).getUTCDay()];
    return {
      day, observedDate: date(day),
      visits: level * (1 + (weekday - 1) * seasonality) * pick(0.952, 1.048),
      rate: rate * pick(0.968, 1.032), basket: basket * pick(0.955, 1.045),
      stock: integer(80, 620), updated: date(day) + 'T22:' + String(integer(0, 59)).padStart(2, '0') + ':00Z',
    };
  });

  return scenarios.map(scenario => {
    const caseId = 'obs-' + id();
    const scope = { schemaVersion: 1 as const, caseId, storeId, skuId };
    const observations: Observation[] = [];
    for (const row of days) {
      const { day, observedDate } = row;
      const active = day >= d;
      const soldOut = 'EFGI'.includes(scenario) && day >= l && day < restore;
      const visitorFactor = !active ? 1 : 'AGL'.includes(scenario) ? exposure : scenario === 'J' ? joint : 1;
      const orderFactor = !active ? 1 : 'BCDFK'.includes(scenario) ? checkout : scenario === 'J' ? joint : 1;
      const basketFactor = active && scenario === 'H' ? smaller : 1;
      const visitors = Math.round(row.visits * visitorFactor);
      const paid_orders = soldOut ? 0 : Math.round(visitors * row.rate * orderFactor);
      const markup = (scenario === 'B' && day >= d - 1) || (scenario === 'K' && day >= l);
      const values: Record<Metric, number> = {
        visitors, paid_orders,
        units_sold: Math.round(paid_orders * row.basket * basketFactor),
        stock_on_hand: soldOut ? 0 : row.stock,
        price: markup ? higherPrice : price,
        promotion_active: scenario === 'C' && day < d - 1 ? 1 : 0,
      };
      for (const metric of metrics) {
        const failed = (scenario === 'I' && soldOut && metric === 'stock_on_hand') ||
          (scenario === 'L' && active && (metric === 'visitors' || metric === 'paid_orders'));
        const status = failed ? 'error' : gaps[metric] === day ? 'missing' : 'ok';
        observations.push({
          ...scope, observationId: caseId + '-' + observations.length, observedDate,
          metric, unit: units[metric], source: 'daily-' + metric, status,
          value: status === 'ok' ? values[metric] : null,
          sourceUpdatedAt: status === 'ok' ? row.updated : null, fetchedAt: observedDate + 'T23:59:58Z',
          ...(failed ? { error: 'Daily export unavailable' } : {}),
        });
      }
    }
    const input: BusinessDataset = {
      synthetic: true, provenance: 'internal-matched-replay',
      diagnosisCase: { ...scope, baselineWindow: { start: date(-before), end: date(-1) },
        anomalyWindow: { start: date(0), end: date(after - 1) } },
      observations,
    };
    const label: Label = { caseId, profile: index + 1, scenario, primary: primary[scenario],
      secondary: 'FG'.includes(scenario) ? 'stockout' : null, dayD: date(d), dayL: date(l), restore: date(restore) };
    return { input, label };
  });
}

export function confirmationData() {
  const pairs = Array.from({ length: profiles }, (_, i) => drawProfile(i)).flat();
  pairs.sort((x, y) => x.label.caseId < y.label.caseId ? -1 : x.label.caseId === y.label.caseId ? 0 : 1);
  return { inputs: pairs.map(p => p.input), labels: pairs.map(p => p.label) };
}

export function fingerprints(data: ReturnType<typeof confirmationData>) {
  return { inputs: hash(JSON.stringify(data.inputs)), labels: hash(JSON.stringify(data.labels)) };
}

const sealed = {
  inputs: '5e39069c16adec37c11a171e0b6d25f8969ccbd0633d97d35a414200e1ffe8e5',
  labels: '010af5980f0e3a44262e747c990082751b35c1360eca94559c9d653bfacd35d3',
};
const fixedOrder: Metric[] = ['units_sold','visitors','stock_on_hand','paid_orders','price','promotion_active'];
const disabled = { availability: false, weekday: false, phase: false, accounting: false };
const bootstrapSeed = 948253146;
const archive = new URL('../eval/results/confirmation-first.json', import.meta.url);
type Method = 'default' | 'base' | 'fixed';
export interface Prediction {
  decision: Decision;
  status: Verification['status'];
  reason: string;
  reads: Metric[];
  initial: Cause | null;
  later: Cause | null;
}
type Outputs = Record<Method, Prediction>;
type Row = Outputs & { label: Label };

export function decisionFor(status: Verification['status'], candidate: Cause): Decision {
  return status === 'supported' ? candidate : 'defer';
}

function prediction(ranking: RankedHypothesis[], verdict: Verification, reads: Metric[]): Prediction {
  assert.ok(ranking.length && reads.length >= 2 && reads.length <= 6);
  assert.deepEqual(reads.slice(0, 2).sort(), ['units_sold','visitors']);
  return { decision: decisionFor(verdict.status, ranking[0]!.cause), status: verdict.status,
    reason: verdict.reason, reads: [...reads],
    initial: verdict.initialCause ?? null, later: verdict.laterCause ?? null };
}

// Each method receives only a scoped dataset, never the mechanism or expected answer.
// The report summaries are joined to labels after all three methods finish on all cases.
async function predictions(inputs: BusinessDataset[]) {
  const { diagnoseWithTools } = await import('../src/agent/diagnose.ts');
  const { createJsonReadOnlyTools } = await import('../src/data/json-tools.ts');
  const { rankCauses } = await import('../src/algorithms/ranking.ts');
  const { verifyConclusion } = await import('../src/algorithms/verification.ts');
  async function agent(input: BusinessDataset, base: boolean) {
    const report = await diagnoseWithTools(input.diagnosisCase, createJsonReadOnlyTools(input), {
      synthetic: true, provenance: input.provenance,
      ...(base ? { diagnosticControls: disabled } : {}),
    });
    return prediction(report.ranking, report.verification, report.queriedMetrics);
  }
  async function fixed(input: BusinessDataset) {
    const tools = createJsonReadOnlyTools(input);
    const rows: Observation[] = [], reads: Metric[] = [];
    for (const metric of fixedOrder) {
      rows.push(...await tools.queryMetric(metric));
      reads.push(metric);
      if (reads.length < 2) continue;
      const { ranking, evidence } = rankCauses(input.diagnosisCase, rows);
      const verdict = verifyConclusion(input.diagnosisCase, rows, evidence, ranking, reads);
      if (verdict.status !== 'needs_data' || reads.length === fixedOrder.length) {
        return prediction(ranking, verdict, reads);
      }
    }
    throw new Error('Incomplete fixed-order read schedule');
  }
  const out = new Map<string, Outputs>();
  for (const input of inputs) {
    out.set(input.diagnosisCase.caseId, {
      default: await agent(input, false), base: await agent(input, true), fixed: await fixed(input),
    });
  }
  return out;
}

const byMethod = <T>(fn: (method: Method) => T) =>
  ({ default: fn('default'), base: fn('base'), fixed: fn('fixed') });
const mean = (xs: number[]) => xs.reduce((sum,x) => sum + x, 0) / xs.length;
const rounded = (x: number) => Number(x.toFixed(6));
const right = (r: Row, m: Method) => r[m].decision === r.label.primary;

function accuracy(rows: Row[], method: Method) {
  const visible = rows.filter(r => r.label.primary !== 'defer');
  const withheld = rows.filter(r => r.label.primary === 'defer');
  const correctVisible = visible.filter(r => right(r, method)).length;
  const correctDefer = withheld.filter(r => right(r, method)).length;
  const correct = correctVisible + correctDefer;
  const unnecessaryDeferral = visible.filter(r => r[method].decision === 'defer').length;
  const wrongCause = visible.length - correctVisible - unnecessaryDeferral;
  const overclaim = withheld.length - correctDefer;
  const totalReads = rows.reduce((n,r) => n + r[method].reads.length, 0);
  const later = rows.filter(r => r.label.secondary !== null);
  const laterCorrect = later.filter(r => right(r, method) && r[method].initial === r.label.primary &&
    r[method].later === r.label.secondary).length;
  const relaxedCorrect = rows.filter(r => right(r, method) || (r.label.scenario === 'J' &&
    ['conversion_decline','traffic_decline'].includes(r[method].decision))).length;
  return { n: rows.length, correct, rate: rounded(correct / rows.length),
    visible: visible.length, correctVisible, visibleRate: rounded(correctVisible / visible.length),
    withheld: withheld.length, correctDefer, unnecessaryDeferral, wrongCause, overclaim,
    wrongStrong: wrongCause + overclaim, totalReads, meanReads: rounded(totalReads / rows.length),
    later: later.length, laterCorrect, relaxedCorrect, relaxedRate: rounded(relaxedCorrect / rows.length) };
}

function comparison(groups: Row[][], control: 'base' | 'fixed') {
  const rng = randomStream(bootstrapSeed);
  const delta = (r: Row) => Number(right(r, 'default')) - Number(right(r, control));
  const byProfile = groups.map(group => ({
    correct: mean(group.map(delta)),
    reads: mean(group.map(r => r.default.reads.length - r[control].reads.length)),
  }));
  const sampleCorrect: number[] = [], sampleReads: number[] = [];
  for (let b = 0; b < 10000; b++) {
    let correct = 0, reads = 0;
    for (let i = 0; i < groups.length; i++) {
      const profile = byProfile[Math.floor(rng() * groups.length)]!;
      correct += profile.correct;
      reads += profile.reads;
    }
    sampleCorrect.push(correct / groups.length);
    sampleReads.push(reads / groups.length);
  }
  function estimate(samples: number[], point: number) {
    samples.sort((a,b) => a-b);
    return { mean: rounded(point), interval: [rounded(samples[249]!),rounded(samples[9749]!)] };
  }
  const correctDelta = estimate(sampleCorrect, mean(byProfile.map(r => r.correct)));
  const readDelta = estimate(sampleReads, mean(byProfile.map(r => r.reads)));
  const rows = groups.flat();
  const wins = rows.filter(r => delta(r) > 0).length, losses = rows.filter(r => delta(r) < 0).length;
  const wrongStrongDelta = accuracy(rows, 'default').wrongStrong - accuracy(rows, control).wrongStrong;
  const passes = wrongStrongDelta <= 0 && (control === 'base'
    ? correctDelta.interval[0]! > 0 && readDelta.mean <= 0.5
    : readDelta.interval[1]! < 0 && correctDelta.interval[0]! > -0.03);
  return { wins, losses, ties: rows.length - wins - losses, correctDelta, readDelta, wrongStrongDelta, passes };
}

export function summarize(rows: Row[]) {
  assert.equal(rows.length, profiles * scenarios.length);
  const groups = Array.from({ length: profiles }, (_, i) => rows.filter(r => r.label.profile === i+1));
  for (const group of groups) assert.deepEqual(group.map(r => r.label.scenario).sort(), scenarios);
  const matched = Object.fromEntries(['A/L','E/I','A/G','D/F','D/K'].map(pair => [
    pair, byMethod(m => groups.filter(g => pair.split('/').every(s =>
      g.some(r => r.label.scenario === s && right(r, m)))).length),
  ]));
  const byScenario = Object.fromEntries(scenarios.map(s => {
    const cases = rows.filter(r => r.label.scenario === s);
    return [s, byMethod(m => ({
      correct: cases.filter(r => right(r, m)).length,
      wrongStrong: cases.filter(r => !right(r, m) && r[m].decision !== 'defer').length,
      unnecessaryDeferral: cases.filter(r => !right(r, m) && r[m].decision === 'defer').length,
      reads: cases.reduce((sum, r) => sum + r[m].reads.length, 0),
    }))];
  }));
  return { profiles, methods: byMethod(m => accuracy(rows, m)),
    defaultMinusBase: comparison(groups, 'base'), defaultMinusFixed: comparison(groups, 'fixed'),
    byScenario, matched };
}

async function sourceFingerprints() {
  const files = [
    'scripts/confirmation.ts', 'test/confirmation.test.ts',
    'src/agent/diagnose.ts', 'src/data/json-tools.ts', 'src/domain/contracts.ts', 'src/domain/validation.ts',
    'src/algorithms/ranking.ts', 'src/algorithms/verification.ts', 'src/algorithms/order-accounting.ts',
    'src/algorithms/daily-observations.ts',
  ];
  const entries = await Promise.all(files.map(async file =>
    [file, hash(await readFile(new URL('../' + file, import.meta.url), 'utf8'))]));
  const doc = await readFile(new URL('../docs/confirmation.md', import.meta.url), 'utf8');
  return { protocol: hash(doc.split('## 首次运行记录')[0]!), files: Object.fromEntries(entries) };
}

async function main() {
  const option = process.argv[2];
  const data = confirmationData();
  const seals = fingerprints(data);
  if (option === '--fingerprints') return console.log(JSON.stringify(seals, null, 2));
  assert.deepEqual(seals, sealed, 'The input or label fingerprint differs from the frozen data');
  const sources = await sourceFingerprints();
  if (option === '--check') {
    const saved = JSON.parse(await readFile(archive, 'utf8'));
    assert.deepEqual(saved.fingerprints, seals);
    assert.deepEqual(saved.rows.map((row: Row) => row.label), data.labels);
    const summary = summarize(saved.rows);
    assert.deepEqual(saved.summary, summary);
    assert.equal(sources.protocol, saved.sources.protocol);
    console.log(JSON.stringify({ checks: 'input, labels, protocol and archived scores match',
      changedFiles: Object.keys(saved.sources.files).filter(file => saved.sources.files[file] !== sources.files[file]),
      summary }, null, 2));
    return;
  }
  if (option !== undefined) throw Error('Expected --check, --fingerprints or no argument');
  if (existsSync(archive)) throw Error('First-run archive already exists. Use --check to verify it.');
  const startedAt = new Date().toISOString();
  const outputs = await predictions(data.inputs);
  const rows: Row[] = data.labels.map(label => ({ label, ...outputs.get(label.caseId)! }));
  const summary = summarize(rows);
  assert.deepEqual(await sourceFingerprints(), sources, 'Source changed during the run');
  const record = { protocol: 'internal-matched-replay-v1', synthetic: true,
    scope: 'AI-designed internal holdout, no external validation', node: process.version, startedAt,
    finishedAt: new Date().toISOString(), seed, bootstrapSeed, profiles, fixedOrder,
    baseControls: disabled, fingerprints: seals, sources, summary, rows };
  await writeFile(archive, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(summary, null, 2));
}

if (import.meta.main) await main();
