import assert from 'node:assert/strict';
import test from 'node:test';
import { executeTaskGraph } from '../src/agent/task-executor.ts';

test('M1: the execution entrypoint must reject an empty graph before any verdict or event', async () => {
  let touched = false;
  await assert.rejects(executeTaskGraph([], {
    maxParallel: 1,
    verdict: () => { touched = true; return []; },
    onEvent: () => { touched = true; },
  }), /at least one node/);
  assert.equal(touched, false);
});

import {
  graphCase, runGraph, contextCase, selectArm, scoreArm, runChallenge,
  GRAPH_METHODS, CONTEXT_METHODS, getCase,
} from '../eval/m12-challenge.ts';
import { estimateTokensHeuristic } from '../src/algorithms/context-budget.ts';

test('M1: sibling result is preserved after a thrown node, compared with a real restart', async () => {
  const spec = graphCase(17, 'diagnosis', 2, 'uniform', 'root-throw');
  const local = await runGraph(spec, 'local');
  const restart = await runGraph(spec, 'restart');
  assert.equal(local.calls, 5); // read two, retry one, rank & verify
  assert.equal(restart.calls, 6);
  assert.deepEqual(local.errors, []);
  assert.deepEqual(restart.errors, []);
  assert.deepEqual(local.values, restart.values);
  assert.equal(local.peak, 2);
  assert.equal(local.rounds, 1);
  assert.equal(restart.rounds, 1);
  assert.equal(local.virtualMs, restart.virtualMs); // fewer calls can still take just as many waves
  assert.equal(local.trace.filter(event => event.kind === 'repair')[0].preservedTaskIds?.length, 1);
});

test('M1: contaminated completed values and repeated faults genuinely exercise the executor', async () => {
  for (const fault of ['root-stale', 'leaf-stale', 'two-stale', 'throw-then-stale'] as const) {
    const spec = graphCase(43, 'diamond', 4, 'straggler', fault);
    const clean = await runGraph(graphCase(43, 'diamond', 4, 'straggler', 'ok'), 'local');
    for (const arm of GRAPH_METHODS) {
      const result = await runGraph(spec, arm);
      assert.deepEqual(result.errors, []);
      assert.deepEqual(result.values, clean.values);
      assert.equal(result.rounds, fault === 'throw-then-stale' ? 2 : 1);
      assert.ok(result.wrongBeforeRepair > 0);
      if (fault === 'leaf-stale' && arm === 'local') assert.equal(result.calls, clean.calls + 1);
      if (fault === 'root-stale' && arm === 'restart') assert.equal(result.calls, clean.calls * 2);
    }
  }
});

test('M1: nonretryable and permanent faults stop on every strategy without hiding a failure', async () => {
  for (const fault of ['permanent', 'forbidden'] as const) {
    const spec = graphCase(241, 'chain', 1, 'scale', fault);
    for (const arm of GRAPH_METHODS) {
      const result = await runGraph(spec, arm);
      assert.deepEqual(result.errors, []);
      assert.equal(result.status, fault === 'permanent' ? 'exhausted' : 'forbidden');
      assert.equal(result.attempts[spec.throwId!], fault === 'permanent' ? 2 : 1);
      assert.equal(result.values, null);
    }
  }
});

test('M2: selection sees only chunks and budgets, and facts require the exact source and content', () => {
  const c = contextCase(89, 'stock', 'zh', 12000);
  assert.equal(c.gold.length, 3);
  assert.equal(c.gold.filter(g => g.counter).length, 1);
  assert.ok(c.chunks.filter(t => t.category === 'counter_evidence').length > 1);
  assert.ok(c.chunks.every(chunk => Object.keys(chunk).every(
    key => ['id', 'category', 'importance', 'summaryText', 'fullText'].includes(key))));
  const all = selectArm(c.chunks, c.budget, 'complete');
  assert.deepEqual(scoreArm(c, all).facts, 3);
  assert.equal(scoreArm(c, all).counter, 1);
  assert.equal(scoreArm(c, all).sources, 3);
  assert.equal(scoreArm(c, all.map(chunk => ({ ...chunk, id: 'some-other-id' }))).facts, 0);
  assert.equal(scoreArm(c, all.map(chunk => ({ ...chunk, text: 'unrelated' }))).facts, 0);
  const short = scoreArm(c, selectArm(c.chunks, c.budget, 'summaries'));
  assert.equal(short.facts, 3);
  assert.equal(short.sources, 0);
  assert.deepEqual(contextCase(89, 'stock', 'zh', 0).chunks, c.chunks);
});

test('M2: extreme budgets, CJK and encoded output expose proxy-estimate tradeoffs', () => {
  const c = contextCase(89, 'traffic', 'dense', 12000);
  for (const arm of CONTEXT_METHODS) {
    for (const budget of [0, 1]) assert.deepEqual(selectArm(c.chunks, budget, arm), []);
    const selected = selectArm(c.chunks, c.budget, arm);
    const score = scoreArm(c, selected);
    assert.equal(score.tokens, selected.reduce((n, item) => n + estimateTokensHeuristic(item.text), 0));
    assert.equal(score.overflow, arm === 'fourChars');
    assert.ok(score.bytes > score.tokens);
  }
  const cn = contextCase(89, 'price', 'zh', 160);
  const shown = selectArm(cn.chunks, cn.budget, 'complete');
  assert.equal(scoreArm(cn, shown).overflow, false);
  assert.ok(shown.every(x => cn.chunks.some(c => c.id === x.id &&
    (c.summaryText === x.text || c.fullText === x.text))));
});

test('M1 and M2: original and treatment use shared inputs and the evidence ledger can replay one ID', async () => {
  const g = graphCase(17, 'diagnosis', 2, 'uniform', 'root-throw');
  const first = await getCase(g.id);
  assert.deepEqual(first, await getCase(g.id));
  const c = contextCase(503, 'promo', 'mixed', 96);
  const second = await getCase(c.id);
  assert.deepEqual(second, await getCase(c.id));
  await assert.rejects(getCase('an-unknown-case'), /Unknown case/);
  const result = await runChallenge([17]);
  assert.equal(result.m1.total, 6 * 3 * 3 * 10);
  assert.equal(result.m2.total, 4 * 4 * 8);
  assert.equal(result.m1.ledger.rows.length, result.m1.total);
  assert.equal(result.m2.ledger.rows.length, result.m2.total);
  assert.equal(result.m1.all.local.errors, 0);
  assert.equal(result.m1.all.restart.errors, 0);
  assert.equal(result.m2.all.complete.overflowCases, 0);
  assert.equal(result.m2.primary.complete.factsAvailable, 4 * 4 * 4 * 3);
  for (const {ledger} of [result.m1, result.m2]) {
    assert.equal(new Set(ledger.rows.map(row => row[0])).size, ledger.rows.length);
    assert.ok(ledger.rows.every(row => row.length === ledger.columns.length));
  }
  assert.equal(typeof result.m1.gate.passed, 'boolean');
  assert.equal(typeof result.m2.gate.passed, 'boolean');
});
