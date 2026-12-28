import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { rankCauses } from '../src/algorithms/ranking.ts';
import { makeFixture, queryFixtureMetric } from '../src/data/fixtures.ts';
import type { Observation } from '../src/domain/contracts.ts';

const fixture = makeFixture('stockout', 0);
const start = fixture.diagnosisCase.anomalyWindow.start;
const sales = queryFixtureMetric(fixture, 'units_sold');

async function runWithSales(reads: Observation[][]) {
  let count = 0;
  return diagnoseWithTools(fixture.diagnosisCase, {
    queryMetric(metric) {
      return metric === 'units_sold' ? reads[Math.min(count++, reads.length - 1)] : queryFixtureMetric(fixture, metric);
    },
  });
}

function conflictingSales(): Observation[] {
  const series = sales.map(row => ({ ...row, value: row.observedDate < start ? 100 : 60 }));
  // Averaging the two exports conceals a 40% drop in one source.
  return [...series, ...series.filter(row => row.observedDate >= start).map(row => ({ ...row,
    observationId: `${row.observationId}-other`, source: 'another-export', value: 140 }))];
}

test('conflicting sales trigger a gated sales recheck before the decline screen; a clean refresh recovers', async () => {
  const report = await runWithSales([conflictingSales(), sales]);
  assert.deepEqual(report.queriedMetrics.slice(0, 3), ['units_sold', 'visitors', 'units_sold']);
  assert.equal(report.trace.filter(e => e.kind === 'tool_decision' && e.metric === 'units_sold' && e.decision === 'execute').length, 2);
  assert.equal(report.verification.status, 'supported');
  assert.equal(report.ranking[0].cause, 'stockout');
  assert.ok(!report.observations.some(row => row.source === 'another-export'));
});

test('a repeated sales conflict ends with the unresolved conflict instead of a below-threshold verdict', async () => {
  const report = await runWithSales([conflictingSales()]);
  assert.deepEqual(report.queriedMetrics, ['units_sold', 'visitors', 'units_sold']);
  assert.equal(report.verification.status, 'insufficient');
  assert.match(report.verification.reason, /销量.*冲突/);
  assert.equal(report.verification.salesGap, 'conflict');
  assert.doesNotMatch(report.verification.reason, /未达到异常判断阈值/);
});

test('inadequate fresh coverage in either sales window triggers one recheck and a qualified conclusion', async () => {
  const stale = sales.map(row => row.observedDate < start || row.observedDate === start ? row :
    { ...row, sourceUpdatedAt: '2020-01-01T00:00:00Z' });
  const report = await runWithSales([stale]);
  assert.deepEqual(report.queriedMetrics, ['units_sold', 'visitors', 'units_sold']);
  assert.equal(report.verification.status, 'insufficient');
  assert.match(report.verification.reason, /过期/);
  assert.equal(report.verification.salesGap, 'stale');
});

test('with enough fresh days, outdated outliers cannot manufacture a sales decline', async () => {
  const contaminated = sales.map(row => row.observedDate >= start ? { ...row, value: 100 } :
    row.observedDate === fixture.diagnosisCase.baselineWindow.start
      ? { ...row, value: 1000, sourceUpdatedAt: '2020-01-01T00:00:00Z' } : { ...row, value: 100 });
  const report = await runWithSales([contaminated]);
  assert.deepEqual(report.queriedMetrics, ['units_sold', 'visitors']);
  assert.equal(report.verification.status, 'insufficient');
  assert.match(report.verification.reason, /未达到异常判断阈值/);
});

test('the final report retains the outstanding sales discrepancy when the recheck budget is zero', async () => {
  const report = await diagnoseWithTools(fixture.diagnosisCase, {
    queryMetric: metric => metric === 'units_sold' ? conflictingSales() : queryFixtureMetric(fixture, metric),
  }, { maxFollowUpQueries: 0 });
  assert.equal(report.verification.status, 'insufficient');
  assert.match(report.verification.reason, /最多 0 次补查/);
  assert.equal(report.verification.salesGap, 'conflict');
  assert.match(report.verification.reason, /销量.*冲突/);
  assert.equal(report.queriedMetrics.filter(metric => metric === 'units_sold').length, 1);
});

test('a decline in orders alone is explicitly identified and cannot verify a decline in item volume', async () => {
  const report = await runWithSales([[]]);
  assert.ok(report.queriedMetrics.includes('paid_orders'));
  assert.equal(report.verification.status, 'insufficient');
  assert.match(report.verification.reason, /支付订单数/);
  assert.match(report.verification.reason, /成交件数/);
  assert.equal(report.verification.salesGap, 'missing_units');
});

test('a denied recheck preserves the original sales gap in the final report', async () => {
  let salesReads = 0;
  const report = await diagnoseWithTools(fixture.diagnosisCase, {
    sourceActive: metric => metric !== 'units_sold' || salesReads === 0,
    queryMetric(metric) {
      if (metric !== 'units_sold') return queryFixtureMetric(fixture, metric);
      salesReads++;
      return conflictingSales();
    },
  });
  assert.equal(report.verification.status, 'insufficient');
  assert.equal(report.verification.salesGap, 'conflict');
  assert.equal(salesReads, 1);
});

test('temporal evidence names orders when that is the only available reference series', () => {
  const rows = fixture.observations.filter(row => row.metric !== 'units_sold').map(row =>
    row.metric === 'paid_orders' ? { ...row, value: row.observedDate < start ? 10 : 4 } : row);
  const { evidence } = rankCauses(fixture.diagnosisCase, rows);
  const late = evidence.find(e => e.cause === 'stockout' && e.explanation.includes('晚于'));
  assert.ok(late);
  assert.match(late.explanation, /支付订单数/);
  assert.doesNotMatch(late.explanation, /销量/);
});
