import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnoseFixture, diagnoseWithTools } from '../src/agent/diagnose.ts';
import { executeTaskGraph } from '../src/agent/task-executor.ts';
import { answerFromReport } from '../src/assistant/local-report.ts';
import { makeFixture, queryFixtureMetric } from '../src/data/fixtures.ts';
import type { Metric } from '../src/domain/contracts.ts';

test('AC1 a repaired diagnostic run exposes the rerun branch and retained successful inputs', async () => {
  const fixture = makeFixture('stockout', 0);
  const calls: Metric[] = [];
  const report = await diagnoseWithTools(fixture.diagnosisCase, {
    queryMetric(metric) {
      const first = !calls.includes(metric);
      calls.push(metric);
      if (metric === 'units_sold' && first) throw new Error('temporary outage');
      return queryFixtureMetric(fixture, metric);
    },
  });
  const event = report.trace.find(item => item.kind === 'repair');
  assert.deepEqual(event?.rerunTaskIds, ['sales', 'rank', 'verify']);
  assert.deepEqual(event?.preservedTaskIds, ['traffic']);
  assert.equal(calls.filter(metric => metric === 'visitors').length, 1);
});

test('AC1 an unaffected task still waiting to run is never counted as a preserved result', async () => {
  let attempts = 0;
  const graph = await executeTaskGraph([
    { id: 'a-sales', dependsOn: [], anomalySeverity: 1, estimatedCost: 1,
      run() { if (++attempts === 1) throw new Error('try again'); } },
    { id: 'z-traffic', dependsOn: [], anomalySeverity: 0, estimatedCost: 1, run() {} },
  ], { maxParallel: 1 });
  const event = graph.events.find(item => item.kind === 'repair');
  assert.deepEqual(event?.preservedTaskIds, []);
  assert.deepEqual(event?.taskIds, ['a-sales']);
});

test('AC2 a completed run explains the context selection before its final stop', async () => {
  const report = await diagnoseFixture(makeFixture('stockout', 0),
    { contextWindowTokens: 100, reservedContextTokens: 90 });
  assert.ok(report.context.omittedIds.length > 0 && report.context.items.length > 0);
  assert.equal(report.trace.at(-2)?.kind, 'context');
  assert.equal(report.trace.at(-1)?.kind, 'stop');
  const answer = answerFromReport(report, '有哪些证据？');
  assert.ok(answer.referenceIds.length > 0);
  assert.ok(answer.referenceIds.every(id => report.context.items.some(item => item.id === id)));
});

test('AC2 a zero evidence budget withholds evidence, cause and advice in chat but keeps the full report', async () => {
  const report = await diagnoseFixture(makeFixture('stockout', 0),
    { contextWindowTokens: 100, reservedContextTokens: 100 });
  assert.equal(report.verification.status, 'supported');
  assert.ok(report.evidence.length > 0);
  assert.equal(report.context.items.length, 0);
  for (const question of ['有哪些证据？', '什么原因？', '给我建议', '概览']) {
    const answer = answerFromReport(report, question);
    assert.deepEqual(answer.referenceIds, []);
    assert.match(answer.answer, /完整报告/);
    assert.doesNotMatch(answer.answer, /缺货|可售库存/);
  }
});

test('AC2 chat cannot borrow unselected support when the budget retained only competing evidence', async () => {
  const report = await diagnoseFixture(makeFixture('price_or_promotion_change', 0),
    { contextStrategy: 'priority', contextWindowTokens: 900, reservedContextTokens: 880 });
  assert.equal(report.verification.status, 'supported');
  assert.ok(report.context.items.length > 0);
  assert.ok(report.ranking[0]!.supportEvidenceIds.every(id => report.context.omittedIds.includes(id)));
  const answer = answerFromReport(report, '原因是什么？');
  assert.deepEqual(answer.referenceIds, []);
  assert.match(answer.answer, /完整报告/);
  assert.doesNotMatch(answer.answer, /价格或促销变化/);
});

test('AC2 the default selector makes the same pricing answer citable without exceeding the budget', async () => {
  const report = await diagnoseFixture(makeFixture('price_or_promotion_change', 0),
    { contextWindowTokens: 900, reservedContextTokens: 880 });
  const answer = answerFromReport(report, '原因是什么？');
  assert.ok(report.context.estimatedTokens <= 20);
  assert.ok(answer.referenceIds.some(id=>report.ranking[0].supportEvidenceIds.includes(id)));
  assert.match(answer.answer, /价格或促销变化/);
});

for (const [policy, expected] of [
  [{ businessRisk: 0.9, prerequisiteMet: true }, 'request_approval'],
  [{ businessRisk: 0, prerequisiteMet: false }, 'block'],
] as const) {
  test('AC3 server-side adapter policy yields ' + expected + ' before a follow-up data read', async () => {
    const fixture = makeFixture('stockout', 0);
    const checked: Metric[] = [];
    const queried: Metric[] = [];
    const report = await diagnoseWithTools(fixture.diagnosisCase, {
      queryPolicy(metric) {
        checked.push(metric);
        return metric === 'stock_on_hand' ? policy : { businessRisk: 0.05, prerequisiteMet: true };
      },
      queryMetric(metric) {
        queried.push(metric);
        return queryFixtureMetric(fixture, metric);
      },
    });
    assert.deepEqual(checked, ['units_sold', 'visitors', 'stock_on_hand']);
    assert.deepEqual(queried, ['units_sold', 'visitors']);
    assert.ok(report.trace.some(item => item.metric === 'stock_on_hand' && item.decision === expected));
    assert.equal(report.verification.status, 'insufficient');
  });
}
