/** A separate synthetic protocol. Previous challenge scores are development-only. */
import { hash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { estimateTokensHeuristic as tokens, type ContextChunk } from '../src/algorithms/context-budget.ts';
import { selectBalancedContext } from '../src/algorithms/context-selection-variant.ts';
import { contextCase, selectArm } from './m12-challenge.ts';

const seeds = [2129, 3053, 4099, 5237, 6571, 7919, 8923, 9701];
const bands = [[28, 44], [53, 79], [111, 147], [179, 229], [280, 372]] as const;
const noiseLevels = ['original', 'repeated', 'noisy'] as const;
const methods = ['complete', 'importanceOnly', 'utility', 'balanced'] as const;
type Method = typeof methods[number];
type Text = Pick<ContextChunk, 'id'> & { text: string };
type Fact = { ids: string[]; fact: string; counter: boolean };
export type Task = {
  id: string; seed: number; topic: string; noise: string; band: number;
  budget: number; chunks: ContextChunk[]; key: Fact[];
};
const checks = {
  refund: ['returns', 'onTime'],
  flash: ['threshold', 'east', 'ads', 'memberPrice'],
  transfer: ['east', 'west', 'sold', 'onTime', 'exposure'],
  coupon: ['threshold', 'listPrice', 'sold', 'available'],
  search: ['organic', 'ads', 'sold'],
  launch: ['sold', 'organic', 'west', 'threshold', 'listPrice', 'memberPrice'],
} as const;
type Topic = keyof typeof checks;
type Measure = typeof checks[Topic][number];

// Each source has a business category. Inclusion in a particular question is independent
// of category assignment, source reliability, random presentation order and repetition.
const measurements: Record<Measure, [string, string, ContextChunk['category'], number]> = {
  sold: ['成交件数', 'pieces sold', 'sales_change', -1],
  returns: ['退货件数', 'returned units', 'sales_change', 1],
  east: ['东仓可售量', 'east warehouse available units', 'stockout', -1],
  west: ['西仓可售量', 'west warehouse available units', 'stockout', -1],
  organic: ['自然搜索到店访客', 'organic visitors', 'traffic_change', -1],
  ads: ['广告到店访客', 'campaign visitors', 'traffic_change', 1],
  listPrice: ['商品标价元', 'list price CNY', 'price_change', 1],
  threshold: ['优惠门槛元', 'coupon minimum CNY', 'promotion_change', 1],
  memberPrice: ['会员成交价元', 'member price CNY', 'counter_evidence', 0],
  available: ['持续在售规格数', 'available options', 'counter_evidence', 0],
  exposure: ['渠道总曝光量', 'channel impressions', 'counter_evidence', 0],
  onTime: ['准时到货率%', 'on-time rate %', 'counter_evidence', 0],
};
function random(seed: number) {
  let state = seed;
  return (n: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return Math.floor((state >>> 0) * n / 2 ** 32);
  };
}
function permutation<T>(input: T[], draw: ReturnType<typeof random>) {
  const copy = [...input];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = draw(i + 1);
    [copy[j], copy[i]] = [copy[i]!, copy[j]!];
  }
  return copy;
}

function buildTask(seed: number, topic: Topic, noise: typeof noiseLevels[number]) {
  const draw = random(seed * 31 + Object.keys(checks).indexOf(topic));
  const grouped: { id: string; measure: Measure; fact: string; chunk: ContextChunk }[] = [];
  const nonce = permutation(Array.from({ length: 64 }, (_, i) => 'r-' + (i + 101)), draw);
  const current = '2026-07-18';
  for (const measure of Object.keys(measurements) as Measure[]) {
    const [zh, en, category, direction] = measurements[measure];
    const prior = measure === 'onTime' ? 88 + draw(13) : 50 + draw(120);
    const value = prior + direction * (12 + draw(34));
    const source = 'S' + (2000 + draw(6000));
    const fact = (draw(2) ? zh : en) + ' ' + prior + '→' + value;
    const suffix = ['', '（按自然日）', ' · daily export', '，单品按店铺汇总'][draw(4)]!;
    const summaryText = `${current} | ${source} | ${fact}${suffix}`;
    const id = nonce.pop()!;
    const chunk = { id, category, summaryText,
      fullText: summaryText + ' | source row ' + (100 + draw(900)) + ' | ' + 'Archived transactions. '.repeat(3 + draw(9)),
      importance: (50 + draw(51)) / 100 };
    grouped.push({ id, measure, fact, chunk });
  }
  if (noise !== 'original') {
    // Duplicate high-visibility source records, irrespective of which facts the question asks for.
    const popular = [...grouped].sort((a, b) => b.chunk.importance! - a.chunk.importance!).slice(0, 3);
    for (const original of popular) {
      const copies = 2 + draw(3);
      for (let i = 0; i < copies; i++) {
        const id = nonce.pop()!;
        const extra = i % 2 ? ' · 按同一口径复核' : '';
        grouped.push({ ...original, id, chunk: { ...original.chunk, id,
          summaryText: original.chunk.summaryText + extra, fullText: original.chunk.fullText + extra } });
      }
    }
  }
  // Build aliases only for the corresponding current source, never for the archived records below.
  const key = checks[topic].map(measure => {
    const aliases = grouped.filter(row => row.measure === measure);
    return { ids: aliases.map(row => row.id), fact: aliases[0]!.fact,
      counter: measurements[measure][2] === 'counter_evidence' };
  });
  const chunks = grouped.map(entry => entry.chunk);
  if (noise === 'noisy') {
    const archived = permutation(chunks.slice(0, Object.keys(measurements).length), draw).slice(0, 6);
    for (const item of archived) {
      chunks.push({ ...item, id: nonce.pop()!, importance: (40 + draw(56)) / 100,
        summaryText: item.summaryText.replace(current, '2026-06-06'),
        fullText: item.fullText.replace(current, '2026-06-06') });
    }
    for (const summaryText of ['Export log · OK', '待同步任务队列已清空']) {
      chunks.push({ id: nonce.pop()!, category: 'other', summaryText, importance: 0.96,
        fullText: summaryText + ' | ' + 'batch synced '.repeat(50) });
    }
  }
  return { seed, topic, noise, chunks: permutation(chunks, draw), key };
}

export function* casesForValidation(): Generator<Task> {
  for (const seed of seeds) for (const topic of Object.keys(checks) as Topic[]) {
    const draw = random(seed * 97 + Object.keys(checks).indexOf(topic));
    const budgets = bands.map(([lo, hi]) => lo + draw(hi - lo + 1));
    for (const noise of noiseLevels) {
      const common = buildTask(seed, topic, noise);
      for (const [band, budget] of budgets.entries()) {
        yield { ...common, id: ['balanced', seed, topic, noise, band].join('-'), band, budget };
      }
    }
  }
}

// The key is deliberately absent from this interface.
function select(chunks: ContextChunk[], budget: number, arm: Method) {
  return arm === 'balanced' ? selectBalancedContext(chunks, budget).items : selectArm(chunks, budget, arm);
}
export function score(task: Task, chosen: Text[]) {
  const cost = chosen.reduce((n, item) => n + tokens(item.text), 0);
  const matched = task.key.filter(goal => chosen.some(item => goal.ids.includes(item.id) && item.text.includes(goal.fact)));
  const ids = new Set(chosen.map(item => item.id));
  const selected = task.chunks.filter(c => ids.has(c.id));
  return {
    facts: matched.length, counter: matched.filter(m => m.counter).length, tokens: cost,
    anyCounter: Number(selected.some(c => c.category === 'counter_evidence')),
    categories: new Set(selected.filter(c => c.category !== 'other').map(c => c.category)).size,
    overflows: Number(cost > task.budget),
  };
}

function everyArm<T>(produce: (arm: Method) => T) {
  return Object.fromEntries(methods.map(arm => [arm, produce(arm)])) as Record<Method, T>;
}
function run(task: Task) {
  const { id, seed, topic, noise, band, budget, chunks, key } = task;
  const scores = everyArm(arm => score(task, select(chunks, budget, arm)));
  const required = key.reduce((sum, goal) => {
    const costs = chunks.filter(c => goal.ids.includes(c.id)).flatMap(c => [c.fullText, c.summaryText])
      .filter(t => t.includes(goal.fact)).map(tokens);
    if (!costs.length) throw new Error('Unobservable target fact');
    return sum + Math.min(...costs);
  }, 0);
  return { id, seed, topic, noise, band, budget, scores, feasible: required <= budget,
    facts: key.length, counters: key.filter(g => g.counter).length };
}
export type Trial = ReturnType<typeof run>;
export function developmentRows(): Trial[] {
  const rows: Trial[] = [];
  for (const seed of [17, 43, 89, 137, 241, 503])
    for (const question of ['stock', 'traffic', 'price', 'promo'] as const)
      for (const format of ['zh', 'en', 'dense', 'mixed'] as const)
        for (const [band, budget] of [48, 96, 160, 320].entries()) {
          const { id, chunks, gold } = contextCase(seed, question, format, budget);
          const key = gold.map(g => ({ ids: [g.id], fact: g.fact, counter: g.counter }));
          rows.push(run({ id, seed, topic: question, noise: format, budget, band, chunks, key }));
        }
  return rows;
}

export function summarize(rows: Trial[]) {
  return everyArm(arm => {
    const totals = {
      cases: rows.length, factsAvailable: 0, counterAvailable: 0, positiveAvailable: 0,
      facts: 0, counter: 0, positive: 0, tokens: 0, overflows: 0, feasible: 0, feasibleComplete: 0,
      anyCounter: 0, categories: 0, candidateWins: 0, candidateLosses: 0,
    };
    for (const row of rows) {
      const score = row.scores[arm];
      totals.factsAvailable += row.facts;
      totals.counterAvailable += row.counters;
      totals.positiveAvailable += row.facts - row.counters;
      totals.facts += score.facts;
      totals.counter += score.counter;
      totals.positive += score.facts - score.counter;
      totals.tokens += score.tokens;
      totals.overflows += score.overflows;
      totals.anyCounter += score.anyCounter;
      totals.categories += score.categories;
      totals.feasible += Number(row.feasible);
      totals.feasibleComplete += Number(row.feasible && score.facts === row.facts && !score.overflows);
      totals.candidateWins += Number(row.scores.balanced.facts > score.facts);
      totals.candidateLosses += Number(row.scores.balanced.facts < score.facts);
    }
    return totals;
  });
}

function group(rows: Trial[], key: keyof Trial) {
  return Object.fromEntries(Array.from(Map.groupBy(rows, r => String(r[key])),
    ([name, batch]) => [name, summarize(batch)] as const));
}

export function acceptance(rows: Trial[]) {
  const all = summarize(rows);
  const narrow = rows.filter(r => r.band <= 1);
  const tight = summarize(narrow);
  const { balanced, complete, importanceOnly, utility } = tight;
  const gains = Object.values(group(narrow, 'seed')).filter(g => g.balanced.facts > g.complete.facts).length;
  const criteria = {
    noOverflows: all.balanced.overflows === 0,
    gainTwoPoints: (balanced.facts - complete.facts) * 100 >= 2 * balanced.factsAvailable,
    matchesStrongerBaseline: balanced.facts >= Math.max(importanceOnly.facts, utility.facts),
    noCounterLoss: balanced.counter >= complete.counter,
    positiveLossAtMostOnePoint: (all.complete.positive - all.balanced.positive) * 100 <= all.complete.positiveAvailable,
    noFeasibleBundleLoss: all.balanced.feasibleComplete >= all.complete.feasibleComplete,
    sixSeedsImproved: gains >= 6,
  };
  return { ...criteria, seedsImproved: gains, passed: Object.values(criteria).every(Boolean) };
}

function summarizeSet(rows: Trial[]) {
  const narrow = rows.filter(r => r.band <= 1);
  return {
    all: summarize(rows), tight: summarize(narrow), byBand: group(rows, 'band'),
    tightBy: { seed: group(narrow, 'seed'), topic: group(narrow, 'topic'), noise: group(narrow, 'noise') },
  };
}
const fields = ['facts', 'counter', 'anyCounter', 'categories', 'tokens', 'overflows'] as const;
const sourceFiles = ['eval/m2-balanced.ts', 'eval/m12-challenge.ts', 'src/algorithms/context-budget.ts',
  'src/algorithms/context-selection-variant.ts', 'specs/001-single-sku-sales-diagnosis/m2-balanced.md'];
export async function runStudy() {
  const sourceHashes: Record<string, string> = {};
  for (const path of sourceFiles) {
    sourceHashes[path] = hash('sha256', await readFile(new URL('../' + path, import.meta.url)));
  }
  const development = summarizeSet(developmentRows());
  const rows = Array.from(casesForValidation(), run);
  return {
    version: 'balanced-synthetic-v1', synthetic: true, productionDefaultChanged: false, node: process.version,
    sourceHashes, seeds, bands, noiseLevels, checks,
    development,
    evaluation: {
      ...summarizeSet(rows), acceptance: acceptance(rows),
      ledger: {
        columns: ['caseId', 'budget', 'required', 'requiredCounter', 'feasible',
          ...methods.flatMap(m => fields.map(f => m + '.' + f))],
        rows: rows.map(r => [r.id, r.budget, r.facts, r.counters, Number(r.feasible),
          ...methods.flatMap(m => fields.map(f => r.scores[m][f]))]),
      },
    },
  };
}

async function main(args: string[]) {
  if (args.length === 2 && args[0] === '--case') {
    for (const task of casesForValidation()) if (task.id === args[1]) {
      const decisions = everyArm(arm => {
        const selected = select(task.chunks, task.budget, arm);
        return { selected: selected.map(item => item.id), score: score(task, selected) };
      });
      const chunks = task.chunks.map(({ fullText, ...chunk }) => ({ ...chunk, fullCost: tokens(fullText) }));
      return console.log(JSON.stringify({ task: { ...task, chunks }, decisions }, null, 2));
    }
    throw new Error('Unknown validation case ID');
  }
  if (args.length) throw new Error('Usage: node eval/m2-balanced.ts [--case ID]');
  const result = await runStudy();
  const output = new URL('./results/m2-balanced.json', import.meta.url);
  const temp = new URL(output.href + '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temp, JSON.stringify(result) + '\n');
    await rename(temp, output);
  } finally {
    await rm(temp, { force: true });
  }
  console.log(JSON.stringify({
    output: 'eval/results/m2-balanced.json', cases: result.evaluation.all.complete.cases,
    tightCases: result.evaluation.tight.complete.cases, acceptance: result.evaluation.acceptance,
  }, null, 2));
  if (result.evaluation.all.balanced.overflows) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
