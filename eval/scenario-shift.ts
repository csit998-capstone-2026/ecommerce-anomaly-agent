/**
 * A separate synthetic shop process, not a draw from mock-v1. The protocol,
 * scenario labels, seeds and acceptance rules precede the first evaluation.
 * See specs/001-single-sku-sales-diagnosis/scenario-shift.md.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { rankCauses, type RankingOptions } from '../src/algorithms/ranking.ts';
import { verifyConclusion } from '../src/algorithms/verification.ts';
import { createJsonReadOnlyTools, type BusinessDataset } from '../src/data/json-tools.ts';
import {
  METRIC_UNITS, type Cause, type Metric, type Observation, type RankedHypothesis, type Verification,
} from '../src/domain/contracts.ts';
import { sourceSnapshot } from './source-snapshot.ts';

const METRICS: Metric[] = ['units_sold', 'visitors', 'stock_on_hand', 'paid_orders', 'price', 'promotion_active'];
const BLOCKS = 20;
const BOOTSTRAPS = 2_000;
const BOOTSTRAP_SEED = 850821;
const seeds = Array.from({ length: BLOCKS }, (_, k) => 264201 + k * 811);
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

function random(seed: number) {
  let x = seed;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
}

function world(block: number) {
  const draw = random(seeds[block]);
  const range = (a: number, b: number) => a + draw() * (b - a);
  const n = block % 2 ? 14 : 7;
  const start = block % 3 === 0 ? 1 : 0;
  const late = n === 7 ? 3 + Math.floor(block / 2) % 3 : 6 + block % 4;
  const visitors = range(760, 1860), share = range(0.35, 0.64), buy = range(0.045, 0.115);
  const basket = range(1.35, 2.10), price = Math.round(range(59, 179));
  const coupon = range(1.45, 1.90), hike = range(1.30, 1.45);
  const week = [0.90, 0.98, 1.00, 0.93, 1.15, 1.21, 0.83];
  const days = Array.from({ length: 2 * n }, (_, i) => {
    const demand = visitors * week[i % 7];
    return {
      organic: Math.round(demand * (1 - share) * range(0.92, 1.08)),
      paid: Math.round(demand * share * range(0.92, 1.08)),
      buy: buy * range(0.94, 1.06), basket: basket * range(0.95, 1.05),
      stock: Math.ceil(visitors * buy * basket * 5 * range(0.9, 1.1)),
    };
  });
  const date = (i: number) => new Date(Date.UTC(2025, 3, 7 + block * 35 + i)).toISOString().slice(0, 10);
  return { block, n, start, late, days, date, price, coupon, hike };
}
type World = ReturnType<typeof world>;
type Event = 'ads' | 'coupon' | 'price' | 'payment' | 'depot' | 'offline' | 'basket' | 'displayOnly';
type Kind = 'single' | 'ordered' | 'tied' | 'defer';
type Mask = 'sparse' | 'flat' | 'missingUnits' | 'hiddenInventory' | 'onlySales' | 'conflict' | 'stale';
interface Story {
  title: string;
  kind: Kind;
  first?: Event;
  second?: Event;
  acceptable: Cause[];
  later?: Cause;
  mask?: Mask;
  allowProxy?: boolean;
}

const TRAFFIC = 'traffic_decline', OFFER = 'price_or_promotion_change', PAYMENT = 'conversion_decline', STOCK = 'stockout';
// Admissibility follows what the observer receives, not just the hidden shock.
const stories: Story[] = [
  { title: '付费渠道停投', kind: 'single', first: 'ads', acceptable: [TRAFFIC] },
  { title: '优惠券到期', kind: 'single', first: 'coupon', acceptable: [OFFER] },
  { title: '提价', kind: 'single', first: 'price', acceptable: [OFFER] },
  { title: '支付通道故障', kind: 'single', first: 'payment', acceptable: [PAYMENT] },
  { title: '仓库断供', kind: 'single', first: 'depot', acceptable: [STOCK] },
  { title: '访客归零', kind: 'single', first: 'offline', acceptable: [TRAFFIC] },
  { title: '停投且每周缺两天', kind: 'single', first: 'ads', acceptable: [TRAFFIC], mask: 'sparse' },
  { title: '券到期后断供', kind: 'ordered', first: 'coupon', second: 'depot', acceptable: [OFFER], later: STOCK },
  { title: '提价后断供', kind: 'ordered', first: 'price', second: 'depot', acceptable: [OFFER], later: STOCK },
  { title: '停投后断供', kind: 'ordered', first: 'ads', second: 'depot', acceptable: [TRAFFIC], later: STOCK },
  { title: '支付故障后断供', kind: 'ordered', first: 'payment', second: 'depot', acceptable: [PAYMENT], later: STOCK },
  { title: '断供恢复时停投', kind: 'ordered', first: 'depot', second: 'ads', acceptable: [STOCK], later: TRAFFIC },
  { title: '停投后券到期', kind: 'ordered', first: 'ads', second: 'coupon', acceptable: [TRAFFIC], later: OFFER },
  { title: '停投和券到期同日', kind: 'tied', first: 'ads', second: 'coupon', acceptable: [TRAFFIC, OFFER] },
  { title: '两窗持平', kind: 'defer', acceptable: [], mask: 'flat' },
  { title: '仅运营波动', kind: 'defer', acceptable: [] },
  { title: '组合装取消', kind: 'defer', first: 'basket', acceptable: [] },
  { title: '取消组合装后断供', kind: 'defer', first: 'basket', second: 'depot', acceptable: [], later: STOCK },
  { title: '组合装取消后仅标价变化', kind: 'defer', first: 'basket', second: 'displayOnly', acceptable: [] },
  { title: '缺成交件数', kind: 'defer', first: 'coupon', acceptable: [], mask: 'missingUnits' },
  { title: '库存不可见', kind: 'defer', first: 'depot', acceptable: [], mask: 'hiddenInventory', allowProxy: true },
  { title: '仅销量台账', kind: 'defer', first: 'ads', acceptable: [], mask: 'onlySales' },
  { title: '销量台账冲突', kind: 'defer', first: 'price', acceptable: [], mask: 'conflict' },
  { title: '过期销量快照', kind: 'defer', first: 'payment', acceptable: [], mask: 'stale' },
];

function transact(w: World, story: Story, i: number, disabled?: Event): Record<Metric, number> {
  const d = w.days[story.mask === 'flat' ? i % w.n : i];
  const t = i - w.n;
  const active = (event: Event) => {
    if (disabled === event) return false;
    if (story.first === event) {
      const reopened = event === 'depot' && story.second === 'ads' && t >= w.late;
      return t >= w.start && !reopened;
    }
    return story.second === event && t >= (story.kind === 'tied' ? w.start : w.late);
  };
  const promotion = (story.first === 'coupon' || story.second === 'coupon') && !active('coupon');
  const priceFactor = active('price') ? w.hike : 1;
  const visiblePrice = Math.round(w.price * (active('displayOnly') ? w.hike : priceFactor) * 100) / 100;
  const visitors = active('offline') ? 0 : d.organic + (active('ads') ? 0 : d.paid);
  const buy = d.buy * priceFactor ** -1.6 * (promotion ? w.coupon : 1) * (active('payment') ? 0.43 : 1);
  const stock = active('depot') ? 0 : d.stock;
  const orders = Math.min(stock, Math.round(visitors * buy));
  const units = Math.min(stock, Math.round(orders * (active('basket') ? 1 : d.basket)));
  return { units_sold: units, visitors, stock_on_hand: stock, paid_orders: orders,
    price: visiblePrice, promotion_active: Number(promotion) };
}

function generate(w: World, story: Story, id: number) {
  const { date, n, block } = w;
  const caseId = 'case-' + sha('scenario-shift/v1/' + seeds[block] + '/' + id).slice(0, 14);
  const scope = { schemaVersion: 1 as const, caseId, storeId: 'store-A', skuId: 'item-A' };
  const observations: Observation[] = [];
  const data = Array.from({ length: 2 * n }, (_, i) => transact(w, story, i));
  // Compare a story with itself after removing just one shock. Do this before
  // masking any observations and keep these labels outside the data adapter.
  const events = [story.first, story.second].flatMap((name, index) => {
    if (!name) return [];
    const day = date(n + (index && story.kind !== 'tied' ? w.late : w.start));
    const unitsRestored = data.reduce((sum, row, i) =>
      sum + transact(w, story, i, name).units_sold - row.units_sold, 0);
    if (name === 'displayOnly' ? unitsRestored !== 0 : unitsRestored <= 0) {
      throw new Error('Counterfactual check failed for ' + caseId + '/' + name);
    }
    return [{ name, day, unitsRestored }];
  });
  for (const [i, row] of data.entries()) {
    if (story.mask === 'sparse' && [2, 5].includes(i % 7)) continue;
    for (const metric of METRICS) {
      if (story.mask === 'onlySales' && metric !== 'units_sold') continue;
      if (story.mask === 'hiddenInventory' && metric === 'stock_on_hand') continue;
      const anomalySales = i >= n && metric === 'units_sold';
      const missing = anomalySales && story.mask === 'missingUnits';
      const stale = anomalySales && story.mask === 'stale';
      const record: Observation = {
        ...scope, observationId: 'obs-' + observations.length, source: 'daily-A', observedDate: date(i),
        metric, unit: METRIC_UNITS[metric], status: missing ? 'missing' : 'ok', value: missing ? null : row[metric],
        sourceUpdatedAt: missing ? null : date(stale ? i - 1 : i) + 'T23:05:00Z',
        fetchedAt: date(i + 1) + 'T03:00:00Z',
      };
      observations.push(record);
      if (anomalySales && story.mask === 'conflict') observations.push({
        ...record, observationId: 'obs-' + observations.length, source: 'daily-B',
        value: transact(w, story, i, 'price').units_sold,
      });
    }
  }
  const dataset: BusinessDataset = {
    diagnosisCase: {
      ...scope, baselineWindow: { start: date(0), end: date(n - 1) },
      anomalyWindow: { start: date(n), end: date(2 * n - 1) },
    },
    synthetic: true, observations,
  };
  const reference = {
    kind: story.kind, acceptable: story.acceptable, later: story.later ?? null, events,
    allowProxy: !!story.allowProxy,
  };
  return { block, story: id, dataset, reference };
}

export function generateScenarios() {
  return seeds.flatMap((_, block) => {
    const w = world(block);
    return stories.map((story, index) => generate(w, story, index + 1));
  });
}

type Reference = ReturnType<typeof generate>['reference'];
interface Claim {
  status: Verification['status'];
  top: readonly Cause[];
  initial: Cause | null;
  later: Cause | null;
}
interface Prediction extends Claim {
  queries: Metric[];
}

function ranked(ranking: RankedHypothesis[]): Cause[] {
  return ranking.filter(r => r.score > 0 && r.supportEvidenceIds.length > 0).slice(0, 2).map(r => r.cause);
}

function rankGrade(ref: Reference, top: readonly Cause[]) {
  const firstHit = ref.acceptable.includes(top[0]);
  const targets = ref.kind === 'tied' ? ref.acceptable :
    ref.kind === 'ordered' ? [ref.acceptable[0], ref.later!] : [];
  return { firstHit, dualHits: targets.filter(cause => top.includes(cause)).length };
}

export function grade(ref: Reference, pred: Claim) {
  const issued = pred.status === 'supported';
  const defer = ref.kind === 'defer';
  const { firstHit, dualHits } = rankGrade(ref, pred.top);
  const first = pred.initial ?? pred.top[0];
  const initialHit = firstHit && first === pred.top[0];
  const orderedHit = ref.kind === 'ordered' && issued && initialHit &&
    pred.initial === ref.acceptable[0] && pred.later === ref.later;
  const correct = issued ? initialHit && (!pred.later || orderedHit) : defer;
  const proxyCorrect = correct || (ref.allowProxy && issued && first === PAYMENT && !pred.later);
  return {
    correct, firstHit, dualHits, orderedHit, proxyCorrect,
    wrongStrong: issued && !correct, falseAbstention: !issued && !defer,
  };
}

function prediction(verification: Verification, ranking: RankedHypothesis[], queries: Metric[]): Prediction {
  return {
    status: verification.status, top: ranked(ranking), queries,
    initial: verification.initialCause ?? null, later: verification.laterCause ?? null,
  };
}

async function agent(dataset: BusinessDataset, skipOnset = false): Promise<Prediction> {
  const adapter = createJsonReadOnlyTools(dataset);
  const queries: Metric[] = [];
  const result = await diagnoseWithTools(dataset.diagnosisCase, {
    ...adapter,
    queryMetric(metric, signal) {
      queries.push(metric);
      return adapter.queryMetric(metric, signal);
    },
  }, skipOnset ? { useOnsetFollowUp: false } : {});
  return prediction(result.verification, result.ranking, queries);
}

// Identical immutable snapshots, metric budget and verifier. The only
// difference between these controls is when the verifier may stop reading.
async function orderedReads(dataset: BusinessDataset, earlyStop: boolean) {
  const adapter = createJsonReadOnlyTools(dataset);
  const queries: Metric[] = [];
  const rows: Observation[] = [];
  for (const metric of METRICS) {
    queries.push(metric);
    rows.push(...await adapter.queryMetric(metric));
    const exhausted = queries.length === METRICS.length;
    if (!exhausted && (!earlyStop || queries.length < 2)) continue;
    const { evidence, ranking } = rankCauses(dataset.diagnosisCase, rows);
    const verdict = verifyConclusion(dataset.diagnosisCase, rows, evidence, ranking, queries);
    if (exhausted || verdict.status !== 'needs_data') return prediction(verdict, ranking, queries);
  }
  throw new Error('The metric list must be nonempty');
}

const ablations = {
  withoutTemporal: { useTemporal: false },
  withoutQuality: { useQuality: false },
  withoutCounter: { useCounterEvidence: false },
} satisfies Record<string, RankingOptions>;

async function evaluateOne({ dataset, block, story, reference }: ReturnType<typeof generate>) {
  const predictions = {
    default: await agent(dataset), noOnset: await agent(dataset, true),
    fixed: await orderedReads(dataset, true), all: await orderedReads(dataset, false),
  };
  const rankings = Object.fromEntries(Object.entries(ablations).map(([method, options]) =>
    [method, ranked(rankCauses(dataset.diagnosisCase, dataset.observations, options).ranking)])) as
      Record<keyof typeof ablations, Cause[]>;
  return { caseId: dataset.diagnosisCase.caseId, block, story, reference, predictions, rankings };
}
type Result = Awaited<ReturnType<typeof evaluateOne>>;
type Method = keyof Result['predictions'];
type RankMethod = keyof Result['rankings'] | 'full';

function rankingCounts(rows: Result[], top: (row: Result) => readonly Cause[]) {
  let singleCases = 0, singleHits = 0, orderedCases = 0, orderedFirstHits = 0;
  let dualLabels = 0, dualHits = 0;
  for (const row of rows) {
    const ref = row.reference;
    const hit = rankGrade(ref, top(row));
    if (ref.kind === 'single') {
      singleCases++;
      singleHits += Number(hit.firstHit);
    }
    if (ref.kind === 'ordered') {
      orderedCases++;
      orderedFirstHits += Number(hit.firstHit);
    }
    if (ref.kind === 'ordered' || ref.kind === 'tied') {
      dualLabels += 2;
      dualHits += hit.dualHits;
    }
  }
  return { singleCases, singleHits, orderedCases, orderedFirstHits, dualLabels, dualHits };
}

function counts(rows: Result[], method: Method) {
  const results = rows.map(r => grade(r.reference, r.predictions[method]));
  const queries = rows.reduce((sum, r) => sum + r.predictions[method].queries.length, 0);
  const claims = rows.filter(r => r.predictions[method].status === 'supported').length;
  return {
    cases: rows.length, correct: results.filter(r => r.correct).length,
    proxyCorrect: results.filter(r => r.proxyCorrect).length, claims,
    wrongStrong: results.filter(r => r.wrongStrong).length,
    abstentions: rows.length - claims, falseAbstentions: results.filter(r => r.falseAbstention).length,
    deferCases: rows.filter(r => r.reference.kind === 'defer').length,
    correctDeferrals: results.filter((r, i) => rows[i].reference.kind === 'defer' && r.correct).length,
    orderedHits: results.filter(r => r.orderedHit).length,
    queries, meanQueries: queries / rows.length,
    ...rankingCounts(rows, row => row.predictions[method].top),
  };
}

function methods(rows: Result[]) {
  return {
    default: counts(rows, 'default'), noOnset: counts(rows, 'noOnset'),
    fixed: counts(rows, 'fixed'), all: counts(rows, 'all'),
  };
}

function interval(estimate: number, draws: number[]) {
  draws.sort((a, b) => a - b);
  return {
    estimate, lo: draws[Math.floor(0.025 * (draws.length - 1))],
    hi: draws[Math.ceil(0.975 * (draws.length - 1))],
  };
}

// The unit of resampling is a complete world. Each world contributes the
// same stories, kept together with all of its paired strategy predictions.
function compare(rows: Result[], baseline: Method) {
  const byBlock = seeds.map(() => ({ correct: 0, wrong: 0, queries: 0, cases: 0 }));
  let wins = 0, losses = 0, wrong = 0, queries = 0;
  for (const row of rows) {
    const block = byBlock[row.block];
    const curr = grade(row.reference, row.predictions.default);
    const other = grade(row.reference, row.predictions[baseline]);
    const dc = Number(curr.correct) - Number(other.correct);
    const dw = Number(curr.wrongStrong) - Number(other.wrongStrong);
    const dq = row.predictions.default.queries.length - row.predictions[baseline].queries.length;
    if (dc > 0) wins++;
    if (dc < 0) losses++;
    wrong += dw;
    queries += dq;
    block.correct += dc;
    block.wrong += dw;
    block.queries += dq;
    block.cases++;
  }
  if (!byBlock.every(b => b.cases && b.cases === byBlock[0].cases)) throw new Error('Missing paired world');
  const draw = random(BOOTSTRAP_SEED);
  const correctDraws = [], wrongDraws = [], queryDraws = [];
  for (let trial = 0; trial < BOOTSTRAPS; trial++) {
    let good = 0, bad = 0, cost = 0;
    for (let i = 0; i < BLOCKS; i++) {
      const b = byBlock[Math.floor(draw() * BLOCKS)];
      good += b.correct;
      bad += b.wrong;
      cost += b.queries;
    }
    correctDraws.push(good * 100 / rows.length);
    wrongDraws.push(bad * 100 / rows.length);
    queryDraws.push(cost / rows.length);
  }
  return {
    cases: rows.length, wins, losses, ties: rows.length - wins - losses,
    correctPp: interval((wins - losses) * 100 / rows.length, correctDraws),
    wrongStrongPp: interval(wrong * 100 / rows.length, wrongDraws),
    meanQueries: interval(queries / rows.length, queryDraws),
  };
}

export async function runScenarioShift() {
  const generated = generateScenarios();
  const cases: Result[] = [];
  for (const scenario of generated) cases.push(await evaluateOne(scenario));
  const delayedOffer = cases.filter(r => r.story === 8 || r.story === 9);
  const comparison = (key: Method) => ({ all: compare(cases, key), delayedOffer: compare(delayedOffer, key) });
  const ranking = (key: RankMethod) =>
    rankingCounts(cases, row => key === 'full' ? row.predictions.all.top : row.rankings[key]);
  const byStory = stories.map((story, i) => {
    const group = cases.filter(c => c.story === i + 1);
    return { story: i + 1, title: story.title, kind: story.kind, methods: methods(group) };
  });
  const specification = await readFile(new URL('../specs/001-single-sku-sales-diagnosis/scenario-shift.md', import.meta.url));
  return {
    summary: { cases: cases.length, blocks: BLOCKS, methods: methods(cases), delayedOffer: methods(delayedOffer) },
    provenance: {
      experiment: 'scenario-shift-v1', synthetic: true, node: process.version, seeds,
      specSha256: sha(specification), inputSha256: sha(JSON.stringify(generated.map(r => r.dataset))),
      referenceSha256: sha(JSON.stringify(generated.map(r => [r.dataset.diagnosisCase.caseId, r.reference]))),
      bootstrapSeed: BOOTSTRAP_SEED, bootstrapSamples: BOOTSTRAPS, resamplingUnit: 'whole paired world',
      ...await sourceSnapshot(),
    },
    comparisons: { noOnset: comparison('noOnset'), fixed: comparison('fixed'), all: comparison('all') },
    rankingAblations: {
      full: ranking('full'), withoutTemporal: ranking('withoutTemporal'),
      withoutQuality: ranking('withoutQuality'), withoutCounter: ranking('withoutCounter'),
    },
    byStory,
    failures: cases.flatMap(row => {
      const outcome = grade(row.reference, row.predictions.default);
      return outcome.correct ? [] : [{ caseId: row.caseId, story: row.story,
        kind: outcome.wrongStrong ? 'wrongStrong' : 'falseAbstention' }];
    }),
    limitations: [
      'Internal synthetic stress stories. No independently annotated cases or real stores.',
      'Initial attribution is conditional on the stated simulator and visibility assumptions.',
      'The 480 cases reuse 20 sets of demand shocks. Bootstrap ranges describe these worlds only.',
      'Agent reads enter local adapters. Counts are not latency, token cost or live network calls.',
    ],
    cases,
  };
}

if (import.meta.main) {
  const result = await runScenarioShift();
  const dir = new URL('./results/', import.meta.url);
  await mkdir(dir, { recursive: true });
  await writeFile(new URL('scenario-shift.json', dir), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ summary: result.summary, vsNoOnset: result.comparisons.noOnset }, null, 2));
}
