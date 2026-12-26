import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJsonReadOnlyTools, loadBusinessDataset } from '../src/data/json-tools.ts';
import { makeFixture,queryFixtureMetric } from '../src/data/fixtures.ts';
import { diagnoseWithTools,type DiagnosisReport } from '../src/agent/diagnose.ts';
import { buildDashboard } from '../src/server.ts';
import { dailyProjection, operatorFigures } from '../src/runtime/measurements.ts';
import { answerFromReport } from '../src/assistant/local-report.ts';
import type { Metric } from '../src/domain/contracts.ts';

async function sample(budget=1024){
  const data=await loadBusinessDataset('data/mock-v1/files/examples/sample-02.json');
  const raw=await diagnoseWithTools(data.diagnosisCase,createJsonReadOnlyTools(data),
    {contextWindowTokens:1100,reservedContextTokens:1100-budget});
  return {...raw,figures:operatorFigures(raw)};
}

test('daily observations agree for KPIs, report and citations, with no unqueried price or conversion answer',async()=>{
  const r=await sample();
  const {visitors,stock,conversion,price}=r.figures;
  const day=buildDashboard(r);
  assert.deepEqual(day.run.figures,r.figures);
  assert.deepEqual(day.series,dailyProjection(r.observations).series);
  assert.equal(visitors.state,'available');
  assert.equal((100*visitors.changeRatio!).toFixed(1),'-69.7');
  assert.equal(stock.first,'2025-06-01');
  assert.equal(stock.zeroDays,10);
  assert.equal(stock.days,14);
  assert.equal(price.state,'not_read');
  assert.equal(conversion.state,'not_read');
  const before=JSON.stringify(r);
  for(const [q,pattern] of [['库存有几天为零？',/10 天.*2025-06-01/],['访客下降了多少？',/下降 69.7%/]] as const){
    const answer=answerFromReport(r,q);
    assert.match(answer.answer,pattern);
    assert.ok(answer.referenceIds.length>0);
    assert.ok(answer.referenceIds.every(id=>r.context.items.some(item=>item.id===id)));
  }
  assert.equal(JSON.stringify(r),before);
  assert.match(answerFromReport(r,'价格涨了多少？').answer,/未查询/);
  assert.match(answerFromReport(r,'支付转化率下降了多少？').answer,/未查询/);
  assert.match(answerFromReport(r,'为什么销量下降？').answer,/排查/);
});

test('a zero token budget or a removed citation withholds the number rather than reaching into raw data',async()=>{
  const r=await sample(0);
  const out=answerFromReport(r,'缺货几天？');
  assert.match(out.answer,/预算|完整报告/);
  assert.doesNotMatch(out.answer,/10 天|2025-06/);
  assert.deepEqual(out.referenceIds,[]);
  const sliced=await sample();
  sliced.context.items=sliced.context.items.filter(e=>!e.id.includes('traffic_decline'));
  assert.doesNotMatch(answerFromReport(sliced,'访客跌幅多少？').answer,/69.7%/);
});

test('repeated sources do not double count, stale dates do not fill holes, conflicts suppress comparisons',async()=>{
  const report=await sample();
  const pick=report.observations.find(x=>x.metric==='visitors'&&x.status==='ok')!;
  const more={...pick,observationId:'another',source:'copy'};
  const original=operatorFigures(report);
  const withRow=(extra:typeof pick)=>operatorFigures({...report,observations:[...report.observations,extra]});
  assert.equal(withRow(more).visitors.changeRatio,original.visitors.changeRatio);
  assert.equal(withRow({...more,value:65778}).visitors.state,'conflict');
  assert.equal(withRow({...more,sourceUpdatedAt:'2000-01-01T00:00:00Z',value:65778}).visitors.changeRatio,
    original.visitors.changeRatio);
  const noStock=operatorFigures({...report,observations:report.observations.filter(x=>x.metric!=='stock_on_hand')});
  assert.equal(noStock.stock.state,'incomplete');
  assert.equal(noStock.stock.zeroDays,null);
});

test('conversion is the ratio of sums on matching positive visitor days with independent zero-denominator and baseline checks',async()=>{
  const fixture=makeFixture('conversion_decline',1);
  const metrics=['units_sold','paid_orders','visitors','price'] as Metric[];
  const rows=metrics.flatMap(m=>queryFixtureMetric(fixture,m)).map(row=>{
    const base=row.observedDate<=fixture.diagnosisCase.baselineWindow.end;
    const first=row.observedDate===fixture.diagnosisCase.anomalyWindow.start;
    const value=({price:base?0:20,paid_orders:base?20:first?2:5,visitors:base?100:first?10:100,units_sold:base?40:10})[row.metric]!;
    return {...row,value};
  });
  const report={diagnosisCase:fixture.diagnosisCase,observations:rows,queriedMetrics:metrics,evidence:[]} as unknown as DiagnosisReport;
  const m=operatorFigures(report);
  assert.equal(m.conversion.before.value,.20);
  const after=rows.filter(r=>r.metric==='paid_orders'&&r.observedDate>=fixture.diagnosisCase.anomalyWindow.start).length;
  assert.equal(m.conversion.after.value,(2+5*(after-1))/(10+100*(after-1)));
  assert.equal(m.price.state,'zero_baseline');
  assert.equal(m.price.changeRatio,null);
  assert.equal(operatorFigures({...report,observations:rows.map(row=>row.metric==='visitors'?{...row,value:0}:row)}).conversion.state,'incomplete');
});

test('price and conversion are readings over their own paired days. They do not replace the causal timing check',async()=>{
  const data=await loadBusinessDataset('data/rehearsal/timing.json');
  const base=await diagnoseWithTools(data.diagnosisCase,createJsonReadOnlyTools(data));
  const report={...base,figures:operatorFigures(base)};
  const orders=answerFromReport(report,'支付转化下降了多少？');
  assert.match(orders.answer,/每百访客支付订单数.*下降/);
  assert.match(orders.referenceIds[0],/^ev-conversion_decline-/);
  const price=answerFromReport(report,'售价涨了多少？');
  assert.match(price.answer,/日均商品价格.*元.*上升/);
  assert.match(price.referenceIds[0],/^ev-price_or_promotion_change-/);
  assert.match(answerFromReport(report,'为什么价格变化了？').answer,/先降/);
  const thin={...base,observations:base.observations.filter(r=>r.metric!=='stock_on_hand'||
    r.observedDate===data.diagnosisCase.anomalyWindow.start)};
  assert.equal(operatorFigures(thin).stock.days,1);
  assert.match(answerFromReport({...thin,figures:operatorFigures(thin)},'库存几天为零？').answer,/未记录日期的库存未知/);
});
