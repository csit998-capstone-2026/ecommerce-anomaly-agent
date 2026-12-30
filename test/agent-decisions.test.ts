import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnoseFixture, diagnoseWithTools } from '../src/agent/diagnose.ts';
import { executeTaskGraph } from '../src/agent/task-executor.ts';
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
});
