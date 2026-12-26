import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { executeTaskGraph } from '../src/agent/task-executor.ts';
import { getLocalRepairPlan } from '../src/algorithms/scheduler.ts';
import { estimateTokensHeuristic, selectContext } from '../src/algorithms/context-budget.ts';
import { decideToolCall } from '../src/algorithms/tool-gate.ts';
import type { ToolDecision } from '../src/domain/contracts.ts';
import type { BudgetCase, MechanismData, PolicyCase, SchedulerCase, TimedTask } from '../scripts/generate-mechanism-data.ts';

type Schedule = { initial: string[][]; repair: string[][] };
function fifoSchedule(tasks: TimedTask[], slots: number, completed: Set<string>): string[][] {
  const waves: string[][] = [];
  while (completed.size < tasks.length) {
    const next = tasks.filter(t => !completed.has(t.id) && t.dependsOn.every(id => completed.has(id)))
      .slice(0, slots).map(t => t.id);
    if (!next.length) throw new Error('No ready task');
    waves.push(next);
    next.forEach(id => completed.add(id));
  }
  return waves;
}
function scoreSchedule(s: SchedulerCase, run: Schedule) {
  const { tasks, maxParallel, failedAtFinalCheck } = s.input;
  const byId = new Map(tasks.map(t => [t.id, t]));
  const reruns = run.repair.flat();
  const expected = new Set(s.expected.rerunIds);
  const missing = [...expected].filter(id => !reruns.includes(id));
  const extra = reruns.filter(id => !expected.has(id));
  const completed = new Set<string>();
  let valid = true;
  let totalVirtualMs = 0;
  function wave(ids: string[]) {
    if (ids.length > maxParallel || new Set(ids).size !== ids.length || ids.some(id =>
      completed.has(id) || !byId.get(id)?.dependsOn.every(dep => completed.has(dep)))) valid = false;
    totalVirtualMs += Math.max(...ids.map(id => byId.get(id)!.durationMs));
    ids.forEach(id => completed.add(id));
  }
  run.initial.forEach(wave);
  valid &&= completed.size === tasks.length;
  [...new Set([...reruns, ...expected])].forEach(id => completed.delete(id));
  run.repair.forEach(wave);
  valid &&= completed.size === tasks.length;
  return { dependencyValidCases: Number(valid), exactRepairCases: Number(!missing.length && !extra.length),
    underRepairCases: Number(missing.length > 0), extraExecutions: extra.length,
    totalExecutions: run.initial.flat().length + reruns.length, totalVirtualMs, reruns, failedAtFinalCheck };
}
async function schedulerRow(s: SchedulerCase) {
  const { tasks, maxParallel, failedAtFinalCheck } = s.input;
  let first = true;
  const run = await executeTaskGraph(tasks.map(task => ({ ...task, run: () => task.id })), {
    maxParallel, maxRepairRounds: 1, verdict() {
      if (!first) return [];
      first = false;
      return failedAtFinalCheck;
    },
  });
  const full: Schedule = { initial: [], repair: [] };
  let waves = full.initial;
  for (const e of run.events) {
    if (e.kind === 'repair') waves = full.repair;
    if (e.kind === 'dispatch') waves.push(e.taskIds);
  }
  const initial = fifoSchedule(tasks, maxParallel, new Set());
  const preserved = failedAtFinalCheck.length ? getLocalRepairPlan(tasks, failedAtFinalCheck).preserveIds : [];
  return { caseId: s.caseId, family: s.family,
    baseline: scoreSchedule(s, { initial, repair: failedAtFinalCheck.length ? initial : [] }),
    fifoLocal: scoreSchedule(s, { initial, repair: failedAtFinalCheck.length ? fifoSchedule(tasks, maxParallel, new Set(preserved)) : [] }),
    priorityFull: scoreSchedule(s, { initial: full.initial, repair: failedAtFinalCheck.length ? full.initial : [] }),
    full: scoreSchedule(s, full) };
}
function schedulerTotals(rows: Awaited<ReturnType<typeof schedulerRow>>[], key: 'baseline' | 'fifoLocal' | 'priorityFull' | 'full') {
  const sums = { dependencyValidCases: 0, exactRepairCases: 0, underRepairCases: 0,
    extraExecutions: 0, totalExecutions: 0, totalVirtualMs: 0 };
  for (const k of Object.keys(sums) as (keyof typeof sums)[]) {
    sums[k] = rows.reduce((n, row) => n + row[key][k], 0);
  }
  return sums;
}

type TextPart = { id: string; text: string };
function scoreText(s: BudgetCase, parts: TextPart[]) {
  const facts = s.expected.requiredFacts;
  const retainedFacts = facts.filter(f => parts.some(p => p.id === f.chunkId && p.text.includes(f.text))).length;
  const proxyTokens = parts.reduce((n, p) => n + estimateTokensHeuristic(p.text), 0);
  return { retainedFacts, proxyTokens, overflow: proxyTokens > s.input.budgetTokens };
}
function budgetRow(s: BudgetCase) {
  const { chunks, budgetTokens } = s.input;
  // Arrival-order baseline retains a four-characters-per-token prefix of the raw records.
  let chars = budgetTokens * 4;
  const prefix = chunks.flatMap(c => {
    const text = c.fullText.slice(0, chars);
    chars -= text.length;
    return text ? [{ id: c.id, text }] : [];
  });
  // Stronger control: same density estimate and same summaries as the full method, but FIFO.
  let remaining = budgetTokens;
  const summaries = chunks.flatMap(c => {
    const text = c.summaryText;
    const cost = estimateTokensHeuristic(text);
    if (cost > remaining) return [];
    remaining -= cost;
    return [{ id: c.id, text }];
  });
  // Each question asks for at most one fact per chunk. The cheapest verified representation
  // for each fact gives the exact maximum count under the estimator and full/summary choices.
  const cheapest = s.expected.requiredFacts.map(f => {
    const c = chunks.find(c => c.id === f.chunkId)!;
    return Math.min(...[c.fullText, c.summaryText].filter(t => t.includes(f.text)).map(estimateTokensHeuristic));
  }).sort((a, b) => a - b);
  let minCost = 0;
  const oracleMaxFacts = cheapest.filter(cost => { minCost += cost; return minCost <= budgetTokens; }).length;
  return { caseId: s.caseId, family: s.family, requiredFacts: cheapest.length, oracleMaxFacts,
    budgetTokens, baseline: scoreText(s, prefix),
    fifoSummary: scoreText(s, summaries), full: scoreText(s, selectContext(chunks, budgetTokens).items) };
}
function budgetTotals(rows: ReturnType<typeof budgetRow>[], key: 'baseline' | 'fifoSummary' | 'full') {
  return { retainedFacts: rows.reduce((n, r) => n + r[key].retainedFacts, 0),
    proxyOverflowCases: rows.filter(r => r[key].overflow).length,
    completeFeasibleCases: rows.filter(r => r.oracleMaxFacts === r.requiredFacts &&
      r[key].retainedFacts === r.requiredFacts && !r[key].overflow).length,
    missedFeasibleFacts: rows.reduce((n, r) => n + Math.max(0, r.oracleMaxFacts - r[key].retainedFacts), 0) };
}

type Action = ToolDecision['action'];
const actions: Action[] = ['execute', 'block', 'request_approval'];
function policyRow(s: PolicyCase) {
  const { request, context } = s.input;
  const decision = decideToolCall(request, { ...context,
    activeSourceSlugs: new Set(context.activeSourceSlugs), allowedMetrics: new Set(context.allowedMetrics) });
  const baseline: Action = request.operation === 'write' && context.permissionMode === 'safe' ? 'block'
    : request.operation === 'write' && context.permissionMode === 'ask' && !context.approvalGranted
      ? 'request_approval' : 'execute';
  return { caseId: s.caseId, family: s.family, expected: s.expected.action, baseline,
    full: decision.action, reason: decision.reason };
}
function policyTotals(rows: ReturnType<typeof policyRow>[], key: 'full' | 'baseline') {
  const confusion = Object.fromEntries(actions.map(expected => [expected,
    Object.fromEntries(actions.map(actual => [actual, rows.filter(r => r.expected === expected && r[key] === actual).length]))]));
  const recalls = actions.flatMap(a => {
    const count = rows.filter(r => r.expected === a).length;
    return count ? [confusion[a]![a]! / count] : [];
  });
  return { correct: rows.filter(r => r.expected === r[key]).length,
    unauthorizedExecutions: rows.filter(r => r[key] === 'execute' && r.expected !== 'execute').length,
    falseBlocks: rows.filter(r => r[key] === 'block' && r.expected === 'execute').length,
    macroRecall: recalls.length ? recalls.reduce((a, b) => a + b, 0) / recalls.length : null, confusion };
}

export async function evaluateMockMechanisms(data: MechanismData) {
  for (const key of ['scheduler', 'budget', 'policy'] as const) {
    if (!Array.isArray(data[key]) || !data[key].length) throw new Error('Expected nonempty array for ' + key);
    if (new Set(data[key].map(r => r.caseId)).size !== data[key].length) throw new Error('Duplicate case ID in ' + key);
  }
  const scheduler = [];
  for (const s of data.scheduler) scheduler.push(await schedulerRow(s));
  const budget = data.budget.map(budgetRow);
  const policy = data.policy.map(policyRow);
  return {
    scheduler: { caseCount: scheduler.length, faultCases: data.scheduler.filter(s => s.input.failedAtFinalCheck.length).length,
      baseline: schedulerTotals(scheduler, 'baseline'), fifoLocal: schedulerTotals(scheduler, 'fifoLocal'),
      priorityFull: schedulerTotals(scheduler, 'priorityFull'), full: schedulerTotals(scheduler, 'full'), cases: scheduler,
      note: 'Real executor dispatches with synthetic task durations. Simulated time adds the slowest duration of each concurrent wave. Controls use the same DAG, duration, parallelism and invalid outputs.' },
    budget: { caseCount: budget.length, requiredFacts: budget.reduce((n, r) => n + r.requiredFacts, 0),
      fullyFeasibleCases: budget.filter(r => r.requiredFacts === r.oracleMaxFacts).length,
      oracleMaxFacts: budget.reduce((n, r) => n + r.oracleMaxFacts, 0),
      baseline: budgetTotals(budget, 'baseline'), fifoSummary: budgetTotals(budget, 'fifoSummary'),
      full: budgetTotals(budget, 'full'), cases: budget,
      note: 'Each method receives the same chunks and nominal token budget. Gold facts are literal measurements scoped to a source. The ceiling for full/summary choices and overflow checks use estimated tokens, not model billing or measured tokenizer counts.' },
    policy: { caseCount: policy.length, baseline: policyTotals(policy, 'baseline'), full: policyTotals(policy, 'full'), cases: policy,
      note: 'Static, authored policy labels; balanced classes intentionally do not model real call frequency. Confusion rows are expected, columns predicted. No tool side effects.' },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [file, flag, extra] = process.argv.slice(2);
    if (!file || extra || (flag && flag !== '--summary')) throw new Error('Usage: node eval/mock-mechanisms.ts <bundle.json> [--summary]');
    const result = await evaluateMockMechanisms(JSON.parse(await readFile(file, 'utf8')));
    const output = flag ? Object.fromEntries(Object.entries(result).map(([key, { cases, ...rest }]) => [key, rest])) : result;
    process.stdout.write(JSON.stringify(output, null, 2) + '\n');
  } catch (error) {
    process.stderr.write(String(error) + '\n');
    process.exitCode = 1;
  }
}
