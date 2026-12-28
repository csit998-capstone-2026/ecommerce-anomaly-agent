import assert from 'node:assert/strict';
import test from 'node:test';
import { rankCauses } from '../src/algorithms/ranking.ts';
import { verifyConclusion } from '../src/algorithms/verification.ts';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { buildDashboard } from '../src/server.ts';
import { answerFromReport } from '../src/assistant/local-report.ts';
import { METRIC_UNITS, type Metric, type Observation, type DiagnosisCase } from '../src/domain/contracts.ts';

const scope: DiagnosisCase = {
  schemaVersion: 1, storeId: 'one', skuId: 'one-sku', caseId: 'local-scene',
  baselineWindow: { start: '2026-03-01', end: '2026-03-07' },
  anomalyWindow: { start: '2026-03-08', end: '2026-03-14' },
};

const before: Record<Metric,number> = { units_sold: 100, visitors: 1000, paid_orders: 100,
  stock_on_hand: 200, price: 100, promotion_active: 0 };
function series(transform: (item: Observation, day: number) => Observation | undefined) {
  const rows: Observation[] = [];
  for (const metric of Object.keys(before) as Metric[]) {
    for (let day = 1; day <= 14; day++) {
      const observedDate = '2026-03-' + String(day).padStart(2, '0');
      const row = transform({
        schemaVersion: 1, storeId: scope.storeId, skuId: scope.skuId, caseId: scope.caseId,
        observationId: metric + '-' + day, observedDate, metric, unit: METRIC_UNITS[metric],
        value: day >= 8 && ['units_sold', 'paid_orders'].includes(metric) ? 70 : before[metric],
        status: 'ok', source: 'test', sourceUpdatedAt: observedDate + 'T22:00:00Z',
        fetchedAt: observedDate + 'T23:00:00Z',
      }, day);
      if (row) rows.push(row);
    }
  }
  return rows;
}
function diagnose(rows: Observation[]) {
  return diagnoseWithTools(scope, {queryMetric: async metric => rows.filter(r => r.metric === metric)});
}
function check(rows: Observation[]) {
  const { evidence, ranking } = rankCauses(scope, rows);
  return { evidence, ranking, verdict: verifyConclusion(scope, rows, evidence, ranking, Object.keys(before) as Metric[]) };
}

test('two stale visitor snapshots do not invent a traffic decline on five unchanged fresh days', async () => {
  const rows = series((r, day) => r.metric === 'visitors' && [8,9].includes(day)
    ? { ...r, value: 100, sourceUpdatedAt: '2026-03-01T04:00:00Z' } : r);
  const report = await diagnose(rows);
  assert.notEqual(report.ranking[0].cause, 'traffic_decline');
  assert.equal(report.evidence.some(e => e.observationIds.includes('visitors-8')), false);
  assert.ok(!report.evidence.some(e => e.explanation.includes('转化率下降晚于')));
  assert.equal(report.observations.find(o => o.observationId === 'visitors-8')?.value, 100);
  const data = buildDashboard(report);
  assert.equal(data.series.find(d => d.date === '2026-03-08')?.visitors, null);
  assert.equal(data.sources.find(s => s.metric === 'visitors')?.stale, 2);
});

for (const focus of ['promotion_active','price'] as const) {
  test('an unchanged companion metric cannot validate one day of ' + focus, () => {
    const rows = series((r, day) => {
      if (r.metric !== focus) return r;
      if (![1,8].includes(day)) return;
      return { ...r, value: focus === 'promotion_active' ? Number(day === 1) : day === 1 ? 100 : 140 };
    });
    const { verdict } = check(rows);
    assert.notEqual(verdict.status, 'supported');
  });
  test('a well-covered ' + focus + ' change can stand alone', () => {
    const rows = series((r, day) => {
      if (!['price','promotion_active'].includes(r.metric)) return r;
      if (r.metric !== focus) return;
      return { ...r, value: focus === 'promotion_active' ? Number(day < 8) : day < 8 ? 100 : 140 };
    });
    const { verdict, ranking } = check(rows);
    assert.equal(ranking[0].cause, 'price_or_promotion_change');
    assert.equal(verdict.status, 'supported');
  });
}

function delayedInventory(change: 'offer' | 'price' | 'nothing' | 'unrelated') {
  return series((r, day) => {
    if (r.metric === 'promotion_active' && change === 'offer') return { ...r, value: Number(day < 8) };
    if (r.metric === 'price' && change === 'price' && day >= 8) return { ...r, value: 130 };
    if (r.metric === 'stock_on_hand' && day >= 10 && (change !== 'unrelated' || day < 12)) {
      return { ...r, value: 0 };
    }
    if (['paid_orders','units_sold'].includes(r.metric) && day >= (change === 'unrelated' ? 13 : 10)) {
      return { ...r, value: 0 };
    }
    return r;
  });
}

for (const change of ['offer', 'price'] as const) {
  test('a late shortage triggers a search for the earlier ' + change + ' change before stopping', async () => {
    const rows = delayedInventory(change);
    const result = await diagnose(rows);
    assert.ok(result.queriedMetrics.includes(change === 'offer' ? 'promotion_active' : 'price'));
    assert.ok(result.queriedMetrics.length <= 6);
    assert.equal(result.verification.status, 'supported');
    assert.equal(result.verification.initialCause, 'price_or_promotion_change');
    assert.equal(result.verification.laterCause, 'stockout');
    const event = result.evidence.find(e => e.temporalRole === 'later_contributor');
    assert.equal(event?.eventDay, '2026-03-10');
    assert.equal(event?.salesDropDay, '2026-03-08');
    assert.match(result.recommendation, /库存/);
    const reply = answerFromReport(result, '为什么销量下降？');
    assert.match(reply.answer, /缺货/);
    assert.ok(reply.referenceIds.includes(event!.evidenceId));
    const noContext = {...result, context: {...result.context,
      items: result.context.items.filter(item => item.id !== event!.evidenceId)}};
    assert.doesNotMatch(answerFromReport(noContext, '为什么销量下降？').answer, /缺货/);
    const old = await diagnoseWithTools(scope, {queryMetric: metric => rows.filter(r => r.metric === metric)},
      {useOnsetFollowUp: false});
    assert.equal(old.verification.status, 'insufficient');
  });
}

test('a delayed shortage cannot explain an earlier drop without evidence', async () => {
  // Without the order feed we cannot verify a pre-stockout conversion change.
  const result = await diagnose(delayedInventory('nothing').filter(r => r.metric !== 'paid_orders'));
  assert.notEqual(result.verification.status, 'supported');
  assert.equal(result.verification.laterCause, undefined);
});

test('the default agent and explicit pre-stockout check agree on a documented earlier decline', async () => {
  const rows = delayedInventory('nothing');
  const result = await diagnose(rows);
  const old = await diagnoseWithTools(scope, {queryMetric: metric => rows.filter(r => r.metric === metric)},
    {diagnosticControls: {availability:false,weekday:false,phase:false}});
  assert.notEqual(old.verification.status, 'supported');
  assert.equal(result.verification.initialCause, 'conversion_decline');
  assert.equal(result.verification.laterCause, 'stockout');
  assert.deepEqual(result.verification, (await candidate(rows)).verification);
});

test('no later contribution inferred from a drop only after stock recovered', () => {
  const { evidence } = check(delayedInventory('unrelated'));
  assert.ok(!evidence.some(row => row.explanation.includes('后续加重因素')));
});

test('with no query budget the earlier cause stays unresolved', async () => {
  const rows = delayedInventory('offer');
  const result = await diagnoseWithTools(scope, { queryMetric: metric => rows.filter(r => r.metric === metric) },
    { maxFollowUpQueries: 1 });
  assert.equal(result.verification.status, 'insufficient');
  assert.equal(result.queriedMetrics.length, 3);
  assert.equal(result.verification.initialCause, undefined);
});

const controls = { availability:true, weekday:true, phase:true };
function candidate(rows:Observation[]) {
  return diagnoseWithTools(scope,{queryMetric:metric=>rows.filter(r=>r.metric===metric)},
    {diagnosticControls:controls});
}
test('zero sales and orders with continued visits need a same-day supply check', async () => {
  const rows=series((r,day)=>{
    if(r.metric==='stock_on_hand')return;
    if(day>=8 && ['units_sold','paid_orders'].includes(r.metric))return {...r,value:0};
    return r;
  });
  const report=await candidate(rows);
  assert.notEqual(report.verification.status,'supported');
  assert.ok(report.queriedMetrics.includes('stock_on_hand'));
  assert.match(report.verification.reason,/库存/);
});
test('a weekly low is not the onset of a later inventory problem', async () => {
  const rows=series((r,day)=>{
    if(r.metric==='visitors')return {...r,value:[1,8].includes(day)?610:day>=12?400:1000};
    if(r.metric==='stock_on_hand' && day>=9 && day<12)return {...r,value:0};
    if(['units_sold','paid_orders'].includes(r.metric))
      return {...r,value:[1,8].includes(day)?61:day<8?100:day<12?0:40};
    return r;
  });
  const report=await candidate(rows);
  assert.equal(report.ranking[0].cause,'stockout');
  assert.equal(report.verification.laterCause,undefined);
});
test('early conversion drop on stocked days survives a later supply interruption',async()=>{
  const rows=series((r,day)=>{
    if(day>=11 && ['stock_on_hand','units_sold','paid_orders'].includes(r.metric))return {...r,value:0};
    if(day>=8 && ['units_sold','paid_orders'].includes(r.metric))return {...r,value:35};
    return r;
  });
  const report=await candidate(rows);
  assert.equal(report.verification.initialCause,'conversion_decline');
  assert.equal(report.verification.laterCause,'stockout');
  const support=report.evidence.find(e=>e.cause==='conversion_decline' && e.polarity==='supports');
  assert.ok(support?.observationIds.includes('stock_on_hand-8'));
  assert.ok(!support?.observationIds.includes('paid_orders-11'));
});
test('a basket change and then no stock cannot be called an earlier payment problem',async()=>{
  const rows=series((r,day)=>{
    if(day>=11 && ['stock_on_hand','units_sold','paid_orders'].includes(r.metric))return {...r,value:0};
    if(r.metric==='units_sold')return {...r,value:day<8?170:100};
    if(r.metric==='paid_orders')return {...r,value:100};
    return r;
  });
  assert.notEqual((await candidate(rows)).verification.status,'supported');
});
