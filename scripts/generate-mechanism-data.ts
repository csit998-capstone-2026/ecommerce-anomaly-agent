/** Reproducible synthetic QA workloads; case annotations never enter the production decision functions. */
import { createHash } from 'node:crypto';
import type { TaskNode } from '../src/algorithms/scheduler.ts';
import type { ContextChunk } from '../src/algorithms/context-budget.ts';
import type { Metric, ToolDecision } from '../src/domain/contracts.ts';
import type { ToolCallRequest, ToolGateContext } from '../src/algorithms/tool-gate.ts';

export type MechanismSplit = 'development' | 'evaluation';
type Case<I, E> = { caseId: string; family: string; input: I; expected: E };
export type TimedTask = TaskNode & { durationMs: number };
export type SchedulerCase = Case<{
  tasks: TimedTask[]; maxParallel: number; failedAtFinalCheck: string[];
}, { rerunIds: string[]; rationale: string }>;
export type BudgetCase = Case<{
  chunks: ContextChunk[]; budgetTokens: number; question: string;
}, { requiredFacts: { chunkId: string; text: string }[]; rationale: string }>;
type SerializableContext = Omit<ToolGateContext, 'activeSourceSlugs' | 'allowedMetrics'> &
  { activeSourceSlugs: string[]; allowedMetrics: Metric[] };
export type PolicyCase = Case<{ request: ToolCallRequest; context: SerializableContext },
  { action: ToolDecision['action']; rationale: string }>;
export interface MechanismData { scheduler: SchedulerCase[]; budget: BudgetCase[]; policy: PolicyCase[] }

function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  const int = (n: number) => Math.floor(next() * n);
  const shuffle = <T>(input: T[]) => {
    const copy = [...input];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = int(i + 1);
      [copy[i], copy[j]] = [copy[j]!, copy[i]!];
    }
    return copy;
  };
  return { int, shuffle };
}
type Rng = ReturnType<typeof random>;
const graphs = [
  { name: 'sequential', parents: [[], [0], [1], [2], [3]] },
  { name: 'fan-in', parents: [[], [], [], [], [0, 1, 2, 3], [4]] },
  { name: 'diamond', parents: [[], [0], [0], [1, 2], [0], [3, 4]] },
  { name: 'parallel-streams', parents: [[], [], [0], [1], [2], [3], [4, 5]] },
  { name: 'late-cross-link', parents: [[], [], [0], [1], [1, 2], [2, 3], [4, 5], [6]] },
  { name: 'two-reports', parents: [[], [], [], [0, 1], [2], [3, 4], [1, 4]] },
];
function schedulerCase(caseId: string, i: number, split: MechanismSplit, rng: Rng): SchedulerCase {
  const count = split === 'development' ? 4 : graphs.length;
  const graph = graphs[i % count]!;
  const names = ['sales', 'traffic', 'stock', 'orders', 'price', 'promotion', 'rank', 'verify']
    .slice(0, graph.parents.length);
  const tasks = graph.parents.map((parents, j): TimedTask => ({
    id: names[j]!, dependsOn: parents.map(k => names[k]!),
    anomalySeverity: rng.int(6) / 5, estimatedCost: 1 + rng.int(7),
    durationMs: 10 + rng.int(160),
  }));
  const phase = Math.floor(i / count) % 4;
  const failed = phase === 0 ? [] : rng.shuffle(names).slice(0, phase === 3 ? 2 : 1);
  // Independent oracle: ancestors along incoming edges, while the production algorithm walks outgoing edges.
  const ancestors: Set<string>[] = [];
  graph.parents.forEach((parents, j) => {
    const reachable = new Set([names[j]!]);
    for (const p of parents) for (const ancestor of ancestors[p]!) reachable.add(ancestor);
    ancestors.push(reachable);
  });
  return { caseId, family: graph.name,
    input: { tasks: rng.shuffle(tasks), maxParallel: 1 + rng.int(3), failedAtFinalCheck: failed },
    expected: {
      rerunIds: names.filter((_, j) => failed.some(id => ancestors[j]!.has(id))),
      rationale: 'All nodes finished before the final check. Recompute exactly the invalid outputs and consumers of those outputs.',
    } };
}

const inquiries = [
  { family: 'stockout', question: '商品少卖了多少，库存何时归零，有什么反证？', fields: [0, 1, 4] },
  { family: 'traffic', question: '销量与访客如何变化，相关证据有哪些局限？', fields: [0, 2, 4] },
  { family: 'pricing', question: '价格何时变化？期间销量、流量如何？', fields: [3, 0, 2] },
  { family: 'alternative', question: '同时核对库存、流量及反对解释的证据。', fields: [1, 2, 4] },
  { family: 'price-or-stock', question: '用价格记录和库存记录区分两个候选原因。', fields: [1, 3] },
  { family: 'stock-and-limit', question: '请核对缺货时段、销量以及记录冲突。', fields: [1, 0, 4] },
];
function budgetCase(caseId: string, i: number, split: MechanismSplit, rng: Rng): BudgetCase {
  const familyCount = split === 'development' ? 4 : inquiries.length;
  const inquiry = inquiries[i % familyCount]!;
  const day = 10 + rng.int(16);
  const articles = [
    { id: 'sales', category: 'sales_change', text: `日销量从${42 + rng.int(50)}件降至${6 + rng.int(18)}件` },
    { id: 'stock', category: 'stockout', text: `库存于${day}日${8 + rng.int(9)}时降到零` },
    { id: 'traffic', category: 'traffic_change', text: `异常期访客减少${10 + rng.int(38)}%` },
    { id: 'price', category: 'price_change', text: `商品于${day - 1}日涨价${3 + rng.int(12)}元` },
    { id: 'limit', category: 'counter_evidence', text: `另一个库存来源显示${day}日仍有${1 + rng.int(12)}件` },
  ] as const;
  const notes = ['导出含多个重复页眉。', '记录为逐日汇总。', '原始记录以店铺营业日为准。'];
  const chunks: ContextChunk[] = articles.map((f, j) => {
    const note = notes[rng.int(notes.length)]!.repeat(1 + rng.int(6));
    const source = `经营导出${j + 1}，第${day}日核对。`;
    return { id: f.id, category: f.category, fullText: `${source}${note}${f.text}。`,
      // Some supplied summaries preserve the topic but lose the exact number/time.
      summaryText: (i + j) % 5 === 0 ? `经营导出${j + 1}有变动。详见原始数值。` : f.text + '。',
      importance: 0.25 + rng.int(4) / 4 };
  });
  chunks.push({ id: 'log', category: 'other', fullText: i % 8 === 0
    ? Buffer.from(('mock-export-' + rng.int(100)).repeat(1450)).toString('base64').repeat(2)
    : '无关类目的事件流水。'.repeat(8 + rng.int(24)), summaryText: '无关类目日志。', importance: 0.25 });
  const budgets = [0, 16, 30, 48, 75, 130, 240, 700];
  return { caseId, family: inquiry.family,
    input: { chunks: rng.shuffle(chunks), budgetTokens: budgets[(i + Math.floor(i / 8)) % budgets.length]!,
      question: inquiry.question },
    expected: { requiredFacts: inquiry.fields.map(j => ({ chunkId: articles[j]!.id, text: articles[j]!.text })),
      rationale: 'The business question names the required measurements. Credit requires the literal measurement in the retained text of the correct source.' } };
}

const decisions = ['execute', 'block', 'request_approval'] as const;
const metrics: Metric[] = ['units_sold', 'visitors', 'stock_on_hand', 'paid_orders', 'price', 'promotion_active'];
function policyCase(caseId: string, i: number, rng: Rng): PolicyCase {
  const action = decisions[i % 3]!;
  const variant = Math.floor(i / 3) % 8;
  const metric = metrics[rng.int(metrics.length)]!;
  const alternate = metrics.find(m => m !== metric)!;
  const toolName = 'metric_' + metric;
  const sourceSlug = 'feed-' + rng.int(100);
  const request: ToolCallRequest = { caseId, toolName, sourceSlug, metric, operation: 'read', businessRisk: rng.int(700) / 1000 };
  const context: SerializableContext = { permissionMode: 'safe', activeSourceSlugs: [sourceSlug],
    sourceStates: { [sourceSlug]: 'healthy' }, allowedMetrics: [metric], toolMetrics: { [toolName]: [metric] },
    prerequisiteMet: true, approvalGranted: false };
  const highRisk = () => { request.businessRisk = 0.7 + rng.int(301) / 1000; };
  let reason: string;
  // The expected action is assigned by the authored scenario, never by running the policy implementation.
  if (action === 'block') {
    switch (variant) {
      case 0: request.operation = 'write'; context.approvalGranted = true; reason = 'Read-only mode forbids this write even with approval'; break;
      case 1: context.activeSourceSlugs = []; reason = 'Inactive source'; break;
      case 2: context.sourceStates = { [sourceSlug]: 'stale' }; reason = 'Stale source'; break;
      case 3: context.sourceStates = { [sourceSlug]: 'unavailable' }; reason = 'Unavailable source'; break;
      case 4: context.allowedMetrics = [alternate]; reason = 'Requested metric outside authorized scope'; break;
      case 5: context.toolMetrics = { [toolName]: [alternate] }; reason = 'Tool lacks capability'; break;
      case 6: context.prerequisiteMet = false; highRisk(); reason = 'Missing prerequisite takes precedence over an approval request'; break;
      default: context.activeSourceSlugs = []; highRisk(); context.approvalGranted = true; reason = 'Approval cannot activate a disabled source'; break;
    }
  } else if (action === 'request_approval') {
    if (variant % 3 === 0) {
      context.permissionMode = 'ask'; request.operation = 'write'; reason = 'Write in ask mode requires approval';
    } else {
      highRisk();
      if (variant === 1) request.businessRisk = 0.7;
      context.permissionMode = variant % 2 ? 'safe' : 'allow-all';
      reason = 'Risk at or above approval threshold with no approval';
    }
  } else if (variant < 3) {
    reason = 'Authorized low-risk read';
    if (variant === 0) request.businessRisk = 0.699;
  } else if (variant < 6) {
    highRisk(); context.approvalGranted = true; reason = 'Authorized read with explicit approval for elevated risk';
  } else {
    context.permissionMode = 'ask'; request.operation = 'write'; context.approvalGranted = true;
    reason = 'Explicit approval covers this in-scope write in ask mode';
  }
  return { caseId, family: reason, input: { request, context }, expected: { action, rationale: reason } };
}

export function generateMechanismData(seed: number, split: MechanismSplit): MechanismData {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('seed must be a uint32');
  if (split !== 'development' && split !== 'evaluation') throw new Error('Unknown split');
  const rng = random(seed ^ (split === 'development' ? 0x4f920ab8 : 0xca78f19e));
  const n = split === 'development' ? 24 : 72;
  const id = (module: string, i: number) => module + '-' +
    createHash('sha256').update([seed, split, module, i].join('/')).digest('hex').slice(0, 20);
  const ordered = <T extends {caseId: string}>(rows: T[]) =>
    rows.sort((a, b) => a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0);
  return {
    scheduler: ordered(Array.from({ length: n }, (_, i) => schedulerCase(id('m1', i), i, split, rng))),
    budget: ordered(Array.from({ length: n }, (_, i) => budgetCase(id('m2', i), i, split, rng))),
    policy: ordered(Array.from({ length: n * 1.5 }, (_, i) => policyCase(id('m3', i), i, rng))),
  };
}
