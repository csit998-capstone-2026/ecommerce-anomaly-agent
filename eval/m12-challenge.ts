/** Paired synthetic mechanism checks. No mock-v1 inputs, labels or generators are imported. */
import { hash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { executeTaskGraph, type TaskExecutionEvent } from '../src/agent/task-executor.ts';
import { type TaskNode } from '../src/algorithms/scheduler.ts';
import { estimateTokensHeuristic, selectContext, type ContextChunk } from '../src/algorithms/context-budget.ts';

const seeds = [17, 43, 89, 137, 241, 503];
const shapes = ['diagnosis', 'chain', 'fan', 'branches', 'diamond', 'random'] as const;
const profiles = ['uniform', 'scale', 'straggler'] as const;
const slots = [1, 2, 4];
const faults = ['ok', 'root-throw', 'middle-throw', 'leaf-throw', 'root-stale', 'leaf-stale',
  'two-stale', 'throw-then-stale', 'permanent', 'forbidden'] as const;
export const GRAPH_METHODS = ['local', 'restart', 'fixed', 'flatSeverity', 'critical'] as const;
type GraphMethod = typeof GRAPH_METHODS[number];

function rng(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}
function shuffled<T>(values: T[], next: ReturnType<typeof rng>): T[] {
  const out = [...values];
  for (let i = out.length - 1; i; i--) {
    const j = next(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
function indexed<K extends string, V>(keys: readonly K[], value: (key: K) => V): Record<K, V> {
  return Object.fromEntries(keys.map(key => [key, value(key)])) as Record<K, V>;
}
function grouped<T, V>(rows: T[], key: keyof T, summarize: (batch: T[]) => V) {
  const groups = Map.groupBy(rows, item => String(item[key]));
  return Object.fromEntries(Array.from(groups, ([name, batch]) => [name, summarize(batch)]));
}
const sameSet = (a: string[], b: string[]) => a.length === b.length &&
  new Set(a).size === a.length && b.every(id => a.includes(id));

// M1: clean computations, failure injection, observed execution and independent checks.
type TimedNode = TaskNode & { duration: number; salt: number };
function dependencies(shape: typeof shapes[number], next: ReturnType<typeof rng>): number[][] {
  switch (shape) {
    case 'diagnosis': return [[], [], [0, 1], [2]];
    case 'chain': return Array.from({ length: 9 }, (_, i) => i ? [i - 1] : []);
    case 'fan': return [[], [0], [0], [0], [0], [0], [0], [1, 2, 3, 4, 5, 6], [7]];
    case 'branches': return [[], [], [0], [1], [2], [3], [4], [5], [6, 7]];
    case 'diamond': return [[], [], [], [0], [0, 1], [1, 2], [3, 4], [4, 5], [6, 7]];
    case 'random': {
      const edges: number[][] = [[], []];
      for (let i = 2; i < 13; i++) {
        const parents = shuffled(Array.from({ length: i }, (_, j) => j), next);
        edges.push(parents.slice(0, 1 + next(Math.min(i, 3))));
      }
      edges.push(Array.from(edges.keys()).filter(i => edges.every(deps => !deps.includes(i))));
      return edges;
    }
  }
}

export function graphCase(seed: number, shape: typeof shapes[number], parallel: number,
  profile: typeof profiles[number], fault: typeof faults[number]) {
  const next = rng(seed * 71 + shapes.indexOf(shape));
  const graph = dependencies(shape, next);
  const ids = shape === 'diagnosis' ? ['sales', 'traffic', 'rank', 'verify'] : graph.map((_, i) => 'n' + i);
  const order = shuffled(ids, next);
  const root = next(graph.filter(item => !item.length).length);
  const leaf = graph.length - 1;
  const start = graph.findIndex(item => item.length);
  const middle = start + next(leaf - start);
  const slow = next(graph.length);
  const nodes: TimedNode[] = graph.map((parents, i) => {
    const estimatedCost = 1 + next(5);
    const jitter = next(4);
    const duration = profile === 'uniform' ? 2 : profile === 'scale' ? estimatedCost + jitter
      : i === slow ? 18 : 1 + jitter;
    return { id: ids[i]!, dependsOn: parents.map(j => ids[j]!), estimatedCost, duration,
      anomalySeverity: next(5) / 4, salt: 1 + next(101) };
  });
  const throwId = fault === 'root-throw' ? ids[root] : fault === 'leaf-throw' ? ids[leaf]
    : ['middle-throw', 'permanent', 'forbidden', 'throw-then-stale'].includes(fault) ? ids[middle] : null;
  const stale = fault === 'root-stale' ? [ids[root]!] : fault === 'two-stale' ? [ids[root]!, ids[middle]!]
    : ['leaf-stale', 'throw-then-stale'].includes(fault) ? [ids[leaf]!] : [];
  const expected = fault === 'permanent' ? 'exhausted' : fault === 'forbidden' ? 'forbidden' : 'success';
  return {
    id: ['m1', seed, shape, parallel, profile, fault].join('-'), seed, shape, parallel, profile, fault,
    nodes, order, throwId, stale, expected, maxRepairs: fault === 'throw-then-stale' ? 2 : 1,
  };
}
type GraphCase = ReturnType<typeof graphCase>;

function weights(spec: GraphCase, method: GraphMethod) {
  const path = new Map<string, number>();
  for (const task of spec.nodes.toReversed()) {
    const children = spec.nodes.filter(t => t.dependsOn.includes(task.id));
    path.set(task.id, task.estimatedCost + Math.max(0, ...children.map(t => path.get(t.id)!)));
  }
  const longest = Math.max(...path.values());
  return spec.order.map((id, i) => {
    const task = spec.nodes.find(t => t.id === id)!;
    const anomalySeverity = method === 'fixed' ? 1 - i / spec.nodes.length
      : method === 'flatSeverity' ? 0 : method === 'critical' ? path.get(id)! / longest : task.anomalySeverity;
    return { ...task, anomalySeverity };
  });
}

// Topological arithmetic oracle ignores the executor's own schedule and repair helpers.
function cleanValues(nodes: TimedNode[]) {
  const values = new Map<string, number>();
  for (const task of nodes) {
    let value = task.salt;
    for (const parent of task.dependsOn) value += values.get(parent)!;
    values.set(task.id, value);
  }
  return values;
}

export async function runGraph(spec: GraphCase, method: GraphMethod, wall = false) {
  const { nodes, parallel, maxRepairs } = spec;
  const expected = cleanValues(nodes);
  const trace: TaskExecutionEvent[] = [], errors: string[] = [];
  const completed = new Set<string>();
  const attempts = indexed(spec.order, () => 0);
  const byId = new Map(nodes.map(t => [t.id, t]));
  let calls = 0, virtualMs = 0, active = 0, peak = 0, rounds = 0, wrongBeforeRepair = 0;
  let pendingFaults: string[] = [];
  let stalePending = spec.stale.length > 0;
  let values: Record<string, number> | null = null;
  let status = 'success';

  function observe(event: TaskExecutionEvent) {
    trace.push(event);
    const ids = event.taskIds;
    if (event.kind === 'dispatch') {
      if (!ids.length || ids.length > parallel || new Set(ids).size !== ids.length ||
          ids.some(id => completed.has(id) || !byId.get(id)?.dependsOn.every(dep => completed.has(dep)))) {
        errors.push('Invalid dispatch');
      }
      virtualMs += Math.max(...ids.map(id => byId.get(id)!.duration));
    } else if (event.kind === 'completed') {
      for (const id of ids) completed.add(id);
    } else {
      const affected = new Set(pendingFaults);
      for (const node of nodes) {
        if (node.dependsOn.some(id => affected.has(id))) affected.add(node.id);
      }
      const keep = [...completed].filter(id => !affected.has(id));
      if (!sameSet(ids, [...affected]) || !sameSet(event.preservedTaskIds ?? [], keep)) {
        errors.push('Incorrect repair frontier or preservation');
      }
      for (const id of ids) completed.delete(id);
      pendingFaults = [];
      rounds++;
    }
  }

  const tasks = weights(spec, method).map(task => ({
    ...task,
    async run(available: ReadonlyMap<string, unknown>) {
      calls++;
      attempts[task.id]++;
      active++;
      peak = Math.max(active, peak);
      if (wall) await delay(task.duration);
      else await Promise.resolve(); // Scoring uses the virtual clock, never a CPU-speed proxy.
      active--;
      if (task.id === spec.throwId && (spec.fault === 'permanent' || attempts[task.id] === 1)) {
        pendingFaults.push(task.id);
        throw new Error('injected task failure');
      }
      let value = task.salt;
      for (const dependency of task.dependsOn) {
        if (!available.has(dependency)) errors.push('Missing dependency at callback');
        value += Number(available.get(dependency));
      }
      return value + Number(stalePending && spec.stale.includes(task.id));
    },
  }));
  // Whole-graph restart uses this exact executor, including its batch barriers. A failure
  // exits a zero-repair execution. A fresh empty execution then spends the same retry budget.
  while (true) {
    try {
      const result = await executeTaskGraph(tasks, {
        maxParallel: parallel, maxRepairRounds: method === 'restart' ? 0 : maxRepairs,
        shouldRetryFailure: () => spec.fault !== 'forbidden',
        onEvent: observe,
        verdict(results) {
          if (!stalePending) return [];
          stalePending = false;
          wrongBeforeRepair = nodes.filter(task => results.get(task.id) !== expected.get(task.id)).length;
          pendingFaults = [...spec.stale];
          return [...spec.stale];
        },
      });
      values = indexed(spec.order, id => Number(result.results.get(id)));
      if (completed.size !== nodes.length || nodes.some(t => values![t.id] !== expected.get(t.id))) {
        errors.push('Dirty or incomplete final output');
      }
      break;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!pendingFaults.length) throw error;
      if (message.startsWith('Non-retryable task failure')) { status = 'forbidden'; break; }
      if (!message.startsWith('Repair budget exhausted')) throw error;
      if (method !== 'restart' || rounds >= maxRepairs) { status = 'exhausted'; break; }
      rounds++;
      completed.clear();
      pendingFaults = [];
      trace.push({ kind: 'repair', taskIds: [...spec.order], preservedTaskIds: [], detail: 'Whole graph restart' });
    }
  }
  const expectedRounds = spec.fault === 'ok' || spec.fault === 'forbidden' ? 0 : maxRepairs;
  if (rounds !== expectedRounds || status !== spec.expected || peak > parallel || active ||
      (spec.stale.length && !wrongBeforeRepair) ||
      calls !== trace.reduce((n, e) => n + (e.kind === 'dispatch' ? e.taskIds.length : 0), 0)) {
    errors.push('Invalid retry, completion, or concurrency accounting');
  }
  if (spec.throwId && attempts[spec.throwId] !== (spec.fault === 'forbidden' ? 1 :
      spec.fault === 'throw-then-stale' && method === 'restart' ? 3 : 2)) errors.push('Wrong failure attempts');
  return { calls, virtualMs, rounds, attempts, status, wrongBeforeRepair, peak, errors, values, trace };
}

// M2: the evidence selection functions receive only snippets and a budget.
// A separate scoring key describes the business checks, not a function of algorithm scores.
const questions = ['stock', 'traffic', 'price', 'promo'] as const;
type Question = typeof questions[number];
const formats = ['zh', 'en', 'dense', 'mixed'] as const;
const budgets = [0, 1, 48, 96, 160, 320, 1024, 12000];
const mainBudgets = [48, 96, 160, 320];
export const CONTEXT_METHODS = ['complete', 'importanceOnly', 'fifo', 'shortest', 'utility',
  'categoryOnly', 'summaries', 'fourChars'] as const;
type ContextMethod = typeof CONTEXT_METHODS[number];
const contradicts: Record<Question, Question> = { stock: 'traffic', traffic: 'stock', price: 'traffic', promo: 'price' };
const metrics = ['sales', ...questions] as const;
type Measurement = typeof metrics[number];
const terms = {
  sales: ['成交件数', 'units sold'], stock: ['可售库存', 'stock available'],
  traffic: ['访客数', 'unique visitors'], price: ['标价元', 'list price CNY'], promo: ['促销状态', 'promotion active'],
};
const categories: Record<Measurement, ContextChunk['category']> = {
  sales: 'sales_change', stock: 'stockout', traffic: 'traffic_change', price: 'price_change', promo: 'promotion_change',
};

function measurement(metric: Measurement, changed: boolean, next: ReturnType<typeof rng>) {
  const base = 80 + next(101);
  switch (metric) {
    case 'sales': return [base, Math.floor(base * (changed ? 0.47 : 0.99))] as const;
    case 'stock': return [base, changed ? 0 : base + 5] as const;
    case 'traffic': return [base * 10, base * (changed ? 4 : 10)] as const;
    case 'price': return [base, base + (changed ? 31 : 0)] as const;
    case 'promo': return [1, changed ? 0 : 1] as const;
  }
}
function classify(metric: Measurement, before: number, after: number) {
  if (metric === 'sales') return categories.sales;
  const supports = metric === 'stock' ? after === 0 : metric === 'price' ? after > before : after < before;
  return supports ? categories[metric] : 'counter_evidence';
}
function contextId(seed: number, question: Question, format: string, budget: number) {
  return ['m2', seed, question, format, budget].join('-');
}

export function contextCase(seed: number, question: Question, format: typeof formats[number], budget: number) {
  const next = rng(seed * 97 + questions.indexOf(question));
  const requested = ['sales', question, contradicts[question]];
  const chunks: ContextChunk[] = [];
  const gold: { id: string; fact: string; reference: string; counter: boolean }[] = [];
  const opaqueIds = shuffled(Array.from({ length: 11 }, (_, i) => 'e-' + String(i + 1).padStart(2, '0')), next);
  const encoded = Buffer.from(Array.from({ length: 192 }, () => next(256))).toString('base64').repeat(80);
  for (const recent of [true, false]) {
    for (const [i, metric] of metrics.entries()) {
      const changed = recent ? metric === 'sales' || metric === question : next(2) === 0;
      const [before, after] = measurement(metric, changed, next);
      const id = opaqueIds.pop()!;
      const zh = format === 'zh' || format === 'mixed' && i % 2 === 0;
      const hasBlob = format === 'dense' || format === 'mixed' && i === 1;
      const date = recent ? '2026-05-14' : '2026-04-16';
      const source = 'S' + (100 + next(900));
      const fact = terms[metric][zh ? 0 : 1] + ' ' + before + '→' + after;
      const reference = source + '/row-' + (1000 + next(9000));
      const summaryText = zh ? `${date} 近七日与上周对照，${fact}，来源 ${source}`
        : `${date} seven days vs prior week, ${fact}, source ${source}`;
      const prose = zh ? '逐日明细已经按自然日去重。' : 'Daily observations are deduplicated by date. ';
      const detail = prose.repeat(2 + next(5));
      const fullText = summaryText + ' | ' + reference + ' | ' + (hasBlob ? encoded : detail);
      // The selector has the adapter's recency and reliability hint, never the answer key.
      const importance = (65 + next(36) - (recent ? 0 : 15)) / 100;
      chunks.push({ id, category: classify(metric, before, after), importance, summaryText, fullText });
      if (recent && requested.includes(metric)) {
        gold.push({ id, fact, reference, counter: metric === contradicts[question] });
      }
    }
  }
  chunks.push({ id: opaqueIds.pop()!, category: 'other', importance: 0.88, summaryText: 'Import job done.',
    fullText: 'Import job done. ' + 'Offset accepted. '.repeat(60) });
  return { id: contextId(seed, question, format, budget), seed, question, format, budget, chunks: shuffled(chunks, next), gold };
}

type Snippet = { id: string; text: string };
const cost = estimateTokensHeuristic;
function cheaper(c: ContextChunk) {
  return cost(c.fullText) <= cost(c.summaryText) ? c.fullText : c.summaryText;
}
export function selectArm(chunks: ContextChunk[], budget: number, method: ContextMethod): Snippet[] {
  const original = new Map(chunks.map(c => [c.id, c]));
  if (method === 'fourChars') {
    // Remove CJK and base64 density signals without changing UTF-16 lengths, ordering or metadata.
    const neutral = chunks.map(c => ({ ...c, summaryText: '.'.repeat(c.summaryText.length),
      fullText: '.'.repeat(c.fullText.length) }));
    return selectContext(neutral, budget).items.map(item => {
      const c = original.get(item.id)!;
      return { id: item.id, text: item.mode === 'full' ? c.fullText : c.summaryText };
    });
  }
  if (method === 'importanceOnly') return selectContext(chunks.map(c => ({ ...c, category: 'other' })), budget).items;
  if (method === 'categoryOnly') return selectContext(chunks.map(c => ({ ...c, importance: 0.5 })), budget).items;
  if (method === 'complete') return selectContext(chunks, budget).items;
  if (method === 'summaries') {
    return selectContext(chunks, budget).items.map(({ id }) => ({ id, text: cheaper(original.get(id)!) }));
  }
  // Alternatives have the same summary/full representations and use the same estimator.
  const parts = chunks.map(c => {
    const text = cheaper(c);
    const tokens = cost(text);
    return { id: c.id, text, tokens, ratio: (c.importance ?? 0.5) / tokens };
  });
  if (method === 'shortest') parts.sort((a, b) => a.tokens - b.tokens);
  if (method === 'utility') parts.sort((a, b) => b.ratio - a.ratio);
  let remaining = budget;
  const selected = parts.filter(item => {
    if (item.tokens > remaining) return false;
    remaining -= item.tokens;
    return true;
  });
  // Spend leftover capacity on full references using the same rule across these three controls.
  const upgrades = selected.map(item => {
    const c = original.get(item.id)!;
    const extra = cost(c.fullText) - item.tokens;
    return { item, extra, score: (c.importance ?? 0.5) / Math.max(1, extra), full: c.fullText };
  }).sort((a, b) => b.score - a.score);
  for (const { item, extra, full } of upgrades) {
    if (extra > remaining) continue;
    item.text = full;
    remaining -= extra;
  }
  return selected.map(({ id, text }) => ({ id, text }));
}

type ContextCase = ReturnType<typeof contextCase>;
export function scoreArm(spec: ContextCase, items: Snippet[]) {
  const tokens = items.reduce((n, item) => n + cost(item.text), 0);
  const bytes = items.reduce((n, item) => n + Buffer.byteLength(item.text, 'utf8'), 0);
  const found = spec.gold.filter(g => items.some(item => item.id === g.id && item.text.includes(g.fact)));
  return {
    facts: found.length, counter: found.filter(g => g.counter).length,
    sources: found.filter(g => items.some(item => item.id === g.id && item.text.includes(g.reference))).length,
    bytes, tokens, overflow: tokens > spec.budget,
  };
}

function contextRow(spec: ContextCase) {
  const { id, seed, question, format, budget, chunks } = spec;
  const costToFit = spec.gold.reduce((n, g) => n + cost(cheaper(chunks.find(c => c.id === g.id)!)), 0);
  const scores = indexed(CONTEXT_METHODS, method => scoreArm(spec, selectArm(chunks, budget, method)));
  return { id, seed, question, format, budget, feasible: costToFit <= budget, scores };
}

// Group summaries are descriptive. Perturbations of the same workload are not independent stores.
async function graphRow(spec: GraphCase) {
  const { id, seed, shape, parallel, profile, fault, expected } = spec;
  const scores = {} as Record<GraphMethod, Pick<Awaited<ReturnType<typeof runGraph>>, 'calls'|'virtualMs'|'rounds'|'errors'>>;
  for (const method of GRAPH_METHODS) {
    const { calls, virtualMs, rounds, errors } = await runGraph(spec, method);
    scores[method] = { calls, virtualMs, rounds, errors };
  }
  return { id, seed, shape, parallel, profile, fault, expected, scores };
}
type GraphRow = Awaited<ReturnType<typeof graphRow>>;
function graphTotals(rows: GraphRow[]) {
  return indexed(GRAPH_METHODS, method => {
    const sums = { cases: rows.length, errors: 0, calls: 0, virtualMs: 0, repairs: 0,
      localFewerCalls: 0, localMoreCalls: 0, localFasterVirtual: 0, localSlowerVirtual: 0 };
    for (const { scores } of rows) {
      const arm = scores[method];
      sums.errors += Number(arm.errors.length > 0);
      sums.calls += arm.calls;
      sums.virtualMs += arm.virtualMs;
      sums.repairs += arm.rounds;
      sums.localFewerCalls += Number(scores.local.calls < arm.calls);
      sums.localMoreCalls += Number(scores.local.calls > arm.calls);
      sums.localFasterVirtual += Number(scores.local.virtualMs < arm.virtualMs);
      sums.localSlowerVirtual += Number(scores.local.virtualMs > arm.virtualMs);
    }
    return sums;
  });
}
function summarizeGraphs(rows: GraphRow[]) {
  const primaryRows = rows.filter(r => r.expected === 'success' && r.fault !== 'ok');
  const all = graphTotals(rows), primary = graphTotals(primaryRows);
  const bySeed = grouped(primaryRows, 'seed', graphTotals);
  const criteria = {
    allMethodsCorrect: GRAPH_METHODS.every(key => all[key].errors === 0),
    noExtraCalls: primary.restart.localMoreCalls === 0,
    tenPercentReduction: primary.local.calls * 10 <= primary.restart.calls * 9,
    everySeedNonnegative: Object.values(bySeed).every(group => group.local.calls <= group.restart.calls),
  };
  const fields = ['calls', 'virtualMs', 'rounds'] as const;
  return {
    total: rows.length, all, primary, gate: { ...criteria, passed: Object.values(criteria).every(Boolean) },
    byFault: grouped(rows, 'fault', graphTotals),
    primaryBy: { seed: bySeed, shape: grouped(primaryRows, 'shape', graphTotals),
      parallel: grouped(primaryRows, 'parallel', graphTotals), profile: grouped(primaryRows, 'profile', graphTotals) },
    violations: rows.flatMap(r => GRAPH_METHODS.flatMap(method => r.scores[method].errors.map(error => [r.id, method, error]))),
    ledger: {
      columns: ['caseId', ...GRAPH_METHODS.flatMap(m => fields.map(k => m + '.' + k))],
      rows: rows.map(r => [r.id, ...GRAPH_METHODS.flatMap(m => fields.map(k => r.scores[m][k]))]),
    },
  };
}

type ContextRow = ReturnType<typeof contextRow>;
function contextTotals(rows: ContextRow[]) {
  return indexed(CONTEXT_METHODS, method => {
    const sums = { cases: rows.length, factsAvailable: 3 * rows.length, facts: 0, counter: 0, positive: 0, sources: 0,
      feasibleCases: 0, feasibleComplete: 0, overflowCases: 0, bytes: 0, tokens: 0,
      fullMoreFacts: 0, fullFewerFacts: 0, fullMoreCounters: 0, fullFewerCounters: 0 };
    for (const { feasible, scores } of rows) {
      const score = scores[method];
      sums.facts += score.facts;
      sums.counter += score.counter;
      sums.positive += score.facts - score.counter;
      sums.sources += score.sources;
      sums.feasibleCases += Number(feasible);
      sums.feasibleComplete += Number(feasible && score.facts === 3 && !score.overflow);
      sums.overflowCases += Number(score.overflow);
      sums.bytes += score.bytes;
      sums.tokens += score.tokens;
      sums.fullMoreFacts += Number(scores.complete.facts > score.facts);
      sums.fullFewerFacts += Number(scores.complete.facts < score.facts);
      sums.fullMoreCounters += Number(scores.complete.counter > score.counter);
      sums.fullFewerCounters += Number(scores.complete.counter < score.counter);
    }
    return sums;
  });
}

function summarizeContexts(rows: ContextRow[]) {
  const main = rows.filter(r => mainBudgets.includes(r.budget));
  const all = contextTotals(rows), primary = contextTotals(main);
  const bySeed = grouped(main, 'seed', contextTotals);
  const { complete, importanceOnly } = primary;
  const criteria = {
    noEstimatedOverflow: all.complete.overflowCases === 0,
    factsGainThreePoints: (complete.facts - importanceOnly.facts) * 100 >= 3 * complete.factsAvailable,
    counterLossAtMostTwoPoints: (importanceOnly.counter - complete.counter) * 100 <= 2 * complete.cases,
    feasibleCoverageNotLower: complete.feasibleComplete >= importanceOnly.feasibleComplete,
    fourSeedsImproved: Object.values(bySeed).filter(group => group.complete.facts > group.importanceOnly.facts).length >= 4,
  };
  const densityBoundary = [19999, 20000, 20001].map(length => ({
    length, estimatedTokens: cost('A'.repeat(length)), fourCharTokens: Math.ceil(length / 4),
  }));
  const fields = ['facts', 'counter', 'sources', 'tokens', 'bytes', 'overflow'] as const;
  return {
    total: rows.length, all, primary, gate: { ...criteria, passed: Object.values(criteria).every(Boolean) },
    byBudget: grouped(rows, 'budget', contextTotals),
    primaryBy: { seed: bySeed, question: grouped(main, 'question', contextTotals), format: grouped(main, 'format', contextTotals) },
    densityBoundary,
    ledger: {
      columns: ['caseId', 'feasible', ...CONTEXT_METHODS.flatMap(m => fields.map(k => m + '.' + k))],
      rows: rows.map(r => [r.id, Number(r.feasible), ...CONTEXT_METHODS.flatMap(m => fields.map(k => Number(r.scores[m][k])))]),
    },
  };
}

function* graphs(usedSeeds: number[]) {
  for (const seed of usedSeeds) for (const shape of shapes) for (const parallel of slots)
    for (const profile of profiles) for (const fault of faults) {
      yield graphCase(seed, shape, parallel, profile, fault);
    }
}

function* contexts(usedSeeds: number[]) {
  for (const seed of usedSeeds) for (const question of questions) for (const format of formats) {
    const shared = contextCase(seed, question, format, 0);
    for (const budget of budgets) yield { ...shared, budget, id: contextId(seed, question, format, budget) };
  }
}

export async function getCase(id: string) {
  if (id.startsWith('m1-')) {
    for (const spec of graphs(seeds)) if (spec.id === id) {
      const methods = {} as Record<GraphMethod, Awaited<ReturnType<typeof runGraph>>>;
      for (const arm of GRAPH_METHODS) methods[arm] = await runGraph(spec, arm);
      return { spec, methods };
    }
  } else if (id.startsWith('m2-')) {
    for (const spec of contexts(seeds)) if (spec.id === id) {
      const methods = indexed(CONTEXT_METHODS, arm => {
        const items = selectArm(spec.chunks, spec.budget, arm);
        return { score: scoreArm(spec, items), selected: items.map(({ id, text }) => {
          const source = spec.chunks.find(c => c.id === id)!;
          return { id, mode: source.fullText === text ? 'full' : 'summary', tokens: cost(text) };
        }) };
      });
      // Keep replay readable: show the verified summaries and full-text costs, not binary-like payloads.
      const chunks = spec.chunks.map(({ fullText, ...c }) => ({ ...c, fullTextCost: cost(fullText) }));
      return { spec: { ...spec, chunks }, methods };
    }
  }
  throw new Error('Unknown case ID');
}

export async function runChallenge(usedSeeds = seeds) {
  if (!usedSeeds.length || new Set(usedSeeds).size !== usedSeeds.length ||
      usedSeeds.some(seed => !seeds.includes(seed))) throw new Error('Use a nonempty subset of the fixed seeds');
  const graphRows: GraphRow[] = [];
  for (const spec of graphs(usedSeeds)) graphRows.push(await graphRow(spec));
  const contextRows = Array.from(contexts(usedSeeds), contextRow);
  const sourceHashes: Record<string, string> = {};
  for (const path of ['eval/m12-challenge.ts', 'src/algorithms/scheduler.ts', 'src/agent/task-executor.ts',
    'src/algorithms/context-budget.ts', 'specs/001-single-sku-sales-diagnosis/m12-challenge.md']) {
    sourceHashes[path] = hash('sha256', await readFile(new URL('../' + path, import.meta.url)));
  }
  return {
    version: 'm12-challenge-v1', synthetic: true, node: process.version, sourceHashes,
    configuration: { seeds: usedSeeds, shapes, slots, profiles, faults, questions, formats, budgets, mainBudgets },
    m1: summarizeGraphs(graphRows), m2: summarizeContexts(contextRows),
  };
}

async function timingProbe() {
  // Explicitly separate variable wall time from the deterministic ledger.
  const out = [];
  for (const spec of [graphCase(17, 'diagnosis', 2, 'uniform', 'root-throw'),
    graphCase(43, 'diamond', 2, 'scale', 'leaf-stale'),
    graphCase(89, 'chain', 1, 'uniform', 'root-stale')]) {
    const pairs = [];
    for (let i = -1; i < 6; i++) {
      const pair = {} as Record<string, number>;
      for (const method of (i % 2 === 0 ? ['local', 'restart'] : ['restart', 'local']) as GraphMethod[]) {
        const start = performance.now();
        const result = await runGraph(spec, method, true);
        pair[method] = Number((performance.now() - start).toFixed(3));
        if (result.errors.length) throw new Error(result.errors.join(', '));
      }
      if (i >= 0) pairs.push(pair);
    }
    out.push({ caseId: spec.id, pairs });
  }
  return { clock: 'wall ms including setTimeout waits and instrumentation, synthetic callbacks only', pairsByCase: out };
}

async function main(args: string[]) {
  if (args.length === 2 && args[0] === '--case') return console.log(JSON.stringify(await getCase(args[1]!), null, 2));
  if (args.length === 1 && args[0] === '--timing') return console.log(JSON.stringify(await timingProbe(), null, 2));
  if (args.length) throw new Error('Usage: node eval/m12-challenge.ts [--case ID | --timing]');
  const result = await runChallenge();
  const target = new URL('./results/m12-challenge.json', import.meta.url);
  const temporary = new URL(target.href + '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, JSON.stringify(result) + '\n');
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(JSON.stringify({
    output: 'eval/results/m12-challenge.json',
    m1: { cases: result.m1.total, primary: result.m1.primary.local.cases, gate: result.m1.gate },
    m2: { cases: result.m2.total, primary: result.m2.primary.complete.cases, gate: result.m2.gate },
  }, null, 2));
  if (result.m1.violations.length || result.m2.all.complete.overflowCases) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
