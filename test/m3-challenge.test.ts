import assert from 'node:assert/strict';
import test from 'node:test';
import { decideToolCall, type ToolCallRequest, type ToolGateContext } from '../src/algorithms/tool-gate.ts';
import { diagnoseWithTools, type ReadOnlyDiagnosisTools } from '../src/agent/diagnose.ts';
import { makeFixture, queryFixtureMetric } from '../src/data/fixtures.ts';
import type { Metric } from '../src/domain/contracts.ts';

const request: ToolCallRequest = {
  caseId: 'case-A', sourceSlug: 'shop', metric: 'stock_on_hand', toolName: 'inventory',
  operation: 'read', businessRisk: 0.7,
};
const context: ToolGateContext = {
  permissionMode: 'safe', activeSourceSlugs: new Set(['shop']), sourceStates: { shop: 'healthy' },
  allowedMetrics: new Set(['stock_on_hand']), prerequisiteMet: true, approvalGranted: true,
};

test('M3 keeps legacy trusted approval and optional capability declarations', () => {
  assert.equal(decideToolCall(request, context).action, 'execute');
  assert.equal(decideToolCall(request, { ...context, approvalScope: { ...request } }).action, 'execute');
  assert.equal(decideToolCall({ ...request, operation: 'write' }, context).action, 'block');
  assert.equal(decideToolCall(request, { ...context, approvalGranted: false }).action, 'request_approval');
  assert.throws(() => decideToolCall({ ...request, businessRisk: NaN }, context), /between 0 and 1/);
});

test('M3 rejects approval for a different case, tool, source, metric, operation or risk', () => {
  for (const delta of [
    { caseId: 'case-B' }, { toolName: 'old-inventory' }, { sourceSlug: 'shop-B' },
    { metric: 'price' }, { operation: 'write' }, { businessRisk: 0.699 },
  ] as const) {
    const approvalScope = { ...request, ...delta };
    assert.equal(decideToolCall(request, { ...context, approvalScope }).action, 'request_approval', JSON.stringify(delta));
  }
  const authorized = { ...context, approvalScope: { ...request } };
  assert.equal(decideToolCall(request, { ...authorized, prerequisiteMet: false }).action, 'block');
});

test('M3 checks runtime types and own properties before trusting authorizations', () => {
  const decide = (overrides: Record<string, unknown>) =>
    decideToolCall(request, { ...context, ...overrides } as ToolGateContext).action;
  for (const value of ['false', 1, {}, ['true']]) {
    assert.equal(decide({ approvalGranted: value }), 'request_approval');
    assert.equal(decide({ prerequisiteMet: value }), 'block');
  }
  assert.equal(decide({ approvalScope: null }), 'request_approval');
  assert.equal(decide({ approvalScope: Object.create(request) }), 'request_approval');
  assert.equal(decide({ sourceStates: Object.create({ shop: 'healthy' }) }), 'block');
  assert.equal(decide({ toolMetrics: Object.create({ inventory: ['stock_on_hand'] }) }), 'block');
  assert.equal(decide({ toolMetrics: { inventory: 'stock_on_hand' } }), 'block');
  assert.equal(decide({ toolMetrics: null }), 'block');
  assert.equal(decide({ activeSourceSlugs: undefined }), 'block');
  assert.equal(decide({ allowedMetrics: undefined }), 'block');
});

const fixture = makeFixture('stockout', 0);

test('M3 configured metadata with no valid answer cannot silently use local defaults', async () => {
  for (const [key, value] of [
    ['sourceActive', undefined], ['sourceActive', 'false'], ['sourceState', null], ['sourceSlug', undefined],
    ['queryPolicy', null], ['queryPolicy', { businessRisk: NaN, prerequisiteMet: true }],
  ] as const) {
    const calls: Metric[] = [];
    const report = await diagnoseWithTools(fixture.diagnosisCase, {
      [key]: () => value,
      queryMetric(metric) { calls.push(metric); return queryFixtureMetric(fixture, metric); },
    } as ReadOnlyDiagnosisTools);
    assert.deepEqual(calls, [], key);
    const checks = report.trace.filter(e => e.kind === 'tool_decision');
    assert.ok(checks.length >= 2 && checks.every(e => e.decision === 'block'), key);
    assert.equal(report.verification.status, 'insufficient');
  }
});

test('M3 checks tool capability at adapter entry and re-checks it after a failed query', async () => {
  let attempts = 0, checks = 0;
  const report = await diagnoseWithTools(fixture.diagnosisCase, {
    sourceSlug: () => 'shared',
    toolMetrics(toolName, sourceSlug) {
      assert.equal(sourceSlug, 'shared');
      if (toolName === 'get_sku_inventory') return ++checks === 1 ? ['stock_on_hand'] : ['price'];
      return ['units_sold', 'visitors'];
    },
    queryMetric(metric) {
      if (metric === 'stock_on_hand' && ++attempts === 1) throw new Error('temporary source outage');
      return queryFixtureMetric(fixture, metric);
    },
  });
  assert.equal(checks, 2);
  assert.equal(attempts, 1);
  assert.deepEqual(report.trace.filter(e => e.metric === 'stock_on_hand' && e.kind === 'tool_decision')
    .map(e => e.decision), ['execute', 'block']);
  assert.equal(report.verification.status, 'insufficient');
  assert.ok(!report.observations.some(row => row.metric === 'stock_on_hand'));
});

test('M3 starts the approved adapter in the same turn without an extra asynchronous gap', async () => {
  const events: string[] = [];
  await diagnoseWithTools(fixture.diagnosisCase, {
    queryPolicy(metric) {
      events.push('checked ' + metric);
      queueMicrotask(() => events.push('tick ' + metric));
      return { businessRisk: 0.1, prerequisiteMet: true };
    },
    queryMetric(metric) {
      events.push('read ' + metric);
      return queryFixtureMetric(fixture, metric);
    },
  });
  for (const metric of ['units_sold', 'visitors', 'stock_on_hand']) {
    const i = events.indexOf('checked ' + metric);
    assert.ok(i >= 0);
    assert.equal(events[i + 1], 'read ' + metric);
    assert.ok(events.includes('tick ' + metric));
  }
});

test('M3 challenge separates contract labels, fault exposure and adapter-entry counts', async () => {
  const { runM3Challenge } = await import('../eval/m3-challenge.ts');
  const { summary, policy, metamorphic, execution } = await runM3Challenge();
  assert.equal(policy.strata.normal.cases, 72);
  assert.equal(policy.strata.normal.strongCorrect, 72);
  assert.equal(policy.strata.combinations.cases, 31 * 6 * 2 * 2);
  assert.equal(new Set(policy.caseIds).size, summary.policyCases);
  assert.equal(policy.reference.length, summary.policyCases);
  for (const method of Object.values(policy.methods)) {
    assert.equal(method.predictions.length, summary.policyCases);
    assert.equal(method.correct + method.errors + method.wrongActions, summary.policyCases);
  }
  assert.equal(summary.fullCorrect, summary.policyCases);
  assert.equal(summary.fullUnsafe, 0);
  assert.ok(summary.strongUnsafe > 0);
  assert.ok(policy.methods.noScope.unsafe > 0);
  assert.equal(policy.methods.alwaysBlock.unsafe, 0);
  assert.equal(policy.methods.alwaysBlock.confusion.execute.execute, 0);
  assert.ok(metamorphic.checks > 0);
  assert.ok(metamorphic.actionChanges > 0);
  assert.deepEqual(metamorphic.failures, []);
  assert.deepEqual(execution.failures, []);
  assert.equal(execution.paired.reached, execution.paired.planned);
  assert.ok(execution.paired.cachedReads > 0);
  assert.equal(execution.paired.liveReads, 0);
  assert.ok(execution.live.forbiddenAttempts > 0);
  assert.equal(execution.live.forbiddenReads, 0);
  assert.equal(execution.live.actualReads, execution.live.allowedAttempts);
  assert.ok(execution.live.policyLookups > execution.cached.policyLookups);
  assert.equal(execution.invalidBatches.length, 4);
  assert.ok(execution.invalidBatches.every(probe => probe.passed && probe.physicalReads === 1));
  assert.equal(summary.passed, true);
});
