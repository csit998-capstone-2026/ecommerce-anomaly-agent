import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { answerFromReport } from '../src/assistant/local-report.ts';
import { makeFixture, queryFixtureMetric } from '../src/data/fixtures.ts';
import type { Observation } from '../src/domain/contracts.ts';
import { buildDashboard } from '../src/server.ts';

const fixture = makeFixture('stockout', 0);
const first = fixture.diagnosisCase.baselineWindow.start;
const start = fixture.diagnosisCase.anomalyWindow.start;
const sales = queryFixtureMetric(fixture, 'units_sold').map(row => ({
  ...row, value: row.observedDate < start ? 100 : 60,
}));
const expired = '2020-01-01T00:00:00Z';

function diagnose(...samples: Observation[][]) {
  let count = 0;
  return diagnoseWithTools(fixture.diagnosisCase, {
    queryMetric(metric) {
      return metric === 'units_sold' ? samples[Math.min(count++, samples.length - 1)] :
        queryFixtureMetric(fixture, metric);
    },
  });
}

test('daily item volumes are compared once per day after excluding stale records', async () => {
  const rows = sales.map((row, i) => i === 0 ? { ...row, sourceUpdatedAt: expired, value: 888 } :
    i === 1 ? { ...row, value: 130 } : i === 2 ? { ...row, value: 70 } : row);
  const report = await diagnose([...rows, { ...rows[1], observationId: 'duplicate', source: 'other' }]);
  assert.deepEqual(report.salesSummary, {
    baselineDays: 6, anomalyDays: 7, baselineDailyAverage: 100, anomalyDailyAverage: 60,
    changeRatio: -0.4, gap: null,
  });
  assert.ok(report.observations.some(row => row.value === 888));
  const dashboard = buildDashboard(report);
  assert.deepEqual(dashboard.run.salesSummary, report.salesSummary);
  assert.equal(dashboard.series.find(row => row.date === first)?.units_sold, null);
  const reply = answerFromReport(report, '销量下降了多少？');
  assert.match(reply.answer, /100.*60.*下降.*40(\.0)?%/);
  assert.deepEqual(reply.referenceIds, []);
});

const conflicting = [...sales, { ...sales[1], source: 'another-source', observationId: 'extra', value: 777 }];
for (const [gap, rows, reason] of [
  ['conflict', conflicting, /冲突/],
  ['stale', sales.map(row => ({ ...row, sourceUpdatedAt: expired })), /过期|早于/],
  ['missing_units', sales.slice(0, 10), /件数/],
  ['missing_units', [], /件数/],
  ['zero_baseline', sales.map(row => ({ ...row, value: row.observedDate < start ? 0 : 60 })), /对照期.*零|对照期.*0/],
] as const) {
  test(`unusable volume (${gap}, ${rows.length} rows) cannot produce a percentage in the report or chat`, async () => {
    const report = await diagnose([...rows]);
    assert.equal(report.verification.status, 'insufficient');
    assert.equal(report.salesSummary.gap, gap);
    assert.equal(report.salesSummary.changeRatio, null);
    assert.equal(report.salesSummary.baselineDailyAverage, null);
    assert.equal(report.salesSummary.anomalyDailyAverage, null);
    const reply = answerFromReport(report, '销量下降幅度是多少？');
    assert.match(reply.answer, reason);
    assert.doesNotMatch(reply.answer, /%/);
    assert.deepEqual(reply.referenceIds, []);
  });
}

test('the final successful read replaces a conflicting initial snapshot', async () => {
  const report = await diagnose(conflicting, sales);
  assert.equal(report.salesSummary.gap, null);
  assert.equal(report.salesSummary.changeRatio, -0.4);
});

test('the suggested next-action question answers with the recommended checks', async () => {
  const report = await diagnose(queryFixtureMetric(fixture, 'units_sold'));
  assert.equal(report.verification.status, 'supported');
  assert.match(answerFromReport(report, '可以先做什么？').answer, /建议先核对缺货日期/);
});

test('a measured change and a supported causal hypothesis remain separate', async () => {
  const report = await diagnose(sales.map(row => ({ ...row, value: row.observedDate < start ? 100 : 95 })));
  assert.equal(report.verification.status, 'insufficient');
  assert.equal(report.salesSummary.changeRatio, -0.05);
  assert.match(answerFromReport(report, '销量下降了多少？').answer, /下降.*5(\.0)?%.*未达到/);
  assert.match(answerFromReport(report, '销量下降的原因是什么？').answer, /不能确定/);
});
