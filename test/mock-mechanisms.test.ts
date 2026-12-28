import assert from 'node:assert/strict';
import test from 'node:test';
import { generateMechanismData } from '../scripts/generate-mechanism-data.ts';
import { evaluateMockMechanisms } from '../eval/mock-mechanisms.ts';

test('M1–M3 workloads reproduce exactly, dev/eval use disjoint IDs and balanced decisions', () => {
  const dev = generateMechanismData(998, 'development');
  const evaluation = generateMechanismData(998, 'evaluation');
  assert.deepEqual(generateMechanismData(998, 'development'), dev);
  assert.deepEqual([dev.scheduler.length, dev.budget.length, dev.policy.length], [24, 24, 36]);
  assert.deepEqual([evaluation.scheduler.length, evaluation.budget.length, evaluation.policy.length], [72, 72, 108]);
  const ids = [...Object.values(dev).flat(), ...Object.values(evaluation).flat()].map(c => c.caseId);
  assert.equal(new Set(ids).size, ids.length);
  for (const action of ['block', 'execute', 'request_approval']) {
    assert.equal(evaluation.policy.filter(c => c.expected.action === action).length, 36);
  }
  for (const sample of evaluation.budget) {
    assert.ok(sample.expected.requiredFacts.length >= 2);
    for (const fact of sample.expected.requiredFacts) {
      assert.ok(sample.input.chunks.find(chunk => chunk.id === fact.chunkId)?.fullText.includes(fact.text));
    }
  }
  assert.notDeepEqual(generateMechanismData(999, 'development').scheduler[0]!.input,
    dev.scheduler[0]!.input);
});

test('replays real modules against file-provided labels and distinguishes impossible budgets', async () => {
  const data = generateMechanismData(998, 'development');
  const result = await evaluateMockMechanisms(data);
  assert.equal(result.scheduler.full.dependencyValidCases, 24);
  assert.equal(result.scheduler.full.exactRepairCases, 24);
  assert.equal(result.scheduler.full.underRepairCases, 0);
  assert.ok(result.scheduler.baseline.extraExecutions > 0);
  assert.ok(result.budget.fullyFeasibleCases > 0 && result.budget.fullyFeasibleCases < 24);
  assert.ok(result.budget.full.retainedFacts <= result.budget.requiredFacts);
  assert.equal(result.budget.full.proxyOverflowCases, 0);
  assert.equal(result.policy.full.correct, 36);
  assert.ok(result.policy.baseline.unauthorizedExecutions > 0);
  assert.equal(result.policy.full.unauthorizedExecutions, 0);
  for (const group of [result.scheduler, result.budget, result.policy]) {
    assert.equal(group.cases.length, group.caseCount);
  }
});

test('public case IDs do not expose template indices, and the read request uses the same opaque join key', () => {
  const d = generateMechanismData(998, 'evaluation');
  for (const group of [d.scheduler, d.budget, d.policy]) {
    const ids = group.map(x => x.caseId);
    assert.ok(ids.every(s => /^m[123]-[0-9a-f]{20}$/.test(s)));
    assert.deepEqual(ids, [...ids].sort());
  }
  assert.ok(d.policy.every(c => c.input.request.caseId === c.caseId));
});
