import { test } from 'node:test';
import assert from 'node:assert/strict';
import { challenge } from '../scripts/operator-corpus.ts';
import { diagnoseWithTools, type AgentOptions } from '../src/agent/diagnose.ts';
import { answerFromReport } from '../src/assistant/local-report.ts';
import { DEFAULT_DIAGNOSTIC_CONTROLS } from '../src/domain/contracts.ts';
import { createJsonReadOnlyTools } from '../src/data/json-tools.ts';
const corpus=[...challenge('development')];
async function run(name:string,options:AgentOptions={}){
  const {input}=corpus.find(x=>x.label.scenario===name)!;
  return diagnoseWithTools(input.diagnosisCase,createJsonReadOnlyTools(input),options);
}

test('M5: a measured normal range and a zero denominator have different operational outcomes',async()=>{
  for(const scenario of ['steady','growth']){
    const report=await run(scenario);
    assert.equal(report.verification.screening?.outcome,'normal');
    assert.equal(report.queriedMetrics.length,2);
    for(const message of ['为什么？','证据呢','反证呢','缺什么','建议','总览']){
      const answer=answerFromReport(report,message);
      assert.match(answer.answer,/未达到|未触发/);
      assert.doesNotMatch(answer.answer,/数据不足|补齐|确定原因|调价|补货|缺货/);
      assert.deepEqual(answer.referenceIds,[]);
    }
    assert.match(report.recommendation,/监测|观察/);
  }
  const zero=await run('zeroBase');
  assert.equal(zero.verification.screening?.outcome,'zero_baseline');
  assert.equal(zero.salesSummary.changeRatio,null);
  assert.equal(zero.queriedMetrics.length,2);
  assert.match(answerFromReport(zero,'我应该怎么办').answer,/基线|对照期/);
  assert.equal((await run('conflict')).verification.screening,undefined);
});

test('M5: a second decline in per-visitor sales requests payment counts even when traffic leads',async()=>{
  const joint=await run('coincide');
  assert.equal(joint.queriedMetrics[2],'paid_orders');
  assert.equal(joint.verification.timing?.outcome,'joint');
  assert.equal(joint.verification.status,'insufficient');
  assert.ok(joint.trace.some(e=>e.kind==='verify'&&e.metric==='paid_orders'&&e.detail.includes('访客')));
  const answer=answerFromReport(joint,'为什么销量大跌');
  assert.match(answer.answer,/同期|同时/);assert.match(answer.answer,/转化/);
  assert.equal(answer.referenceIds.length,2);
  assert.ok(answer.referenceIds.every(id=>joint.context.items.some(i=>i.id===id)));
  const low=await run('coincide',{contextWindowTokens:90,reservedContextTokens:90});
  assert.equal(answerFromReport(low,'原因').referenceIds.length,0);
  assert.doesNotMatch(answerFromReport(low,'原因').answer,/转化|同期/);
  const denied=await run('coincide',{blockedMetrics:['paid_orders']});
  assert.equal(denied.verification.status,'insufficient');
  assert.ok(!denied.queriedMetrics.includes('paid_orders'));
  const missing=await run('missingOrders');
  assert.equal(missing.verification.status,'insufficient');
});

test('M5: traffic decline plus zero sales with visitors needs a stock check even below the aggregate gap threshold',async()=>{
  for(const {input} of corpus.filter(x=>x.label.scenario==='trafficStock')){
    const report=await diagnoseWithTools(input.diagnosisCase,createJsonReadOnlyTools(input));
    assert.ok(report.queriedMetrics.includes('stock_on_hand'));
    assert.equal(report.queriedMetrics[2],'stock_on_hand');
  }
  const pure=await run('traffic');
  assert.equal(pure.verification.status,'supported');
  assert.equal(pure.queriedMetrics.length,2);
  const {input}=structuredClone(corpus.find(x=>x.label.scenario==='traffic')!);
  for(const row of input.observations){
    if(row.observedDate===input.diagnosisCase.anomalyWindow.end&&
        ['units_sold','paid_orders','stock_on_hand'].includes(row.metric))row.value=0;
  }
  const oneDay=await diagnoseWithTools(input.diagnosisCase,createJsonReadOnlyTools(input));
  assert.equal(oneDay.queriedMetrics[2],'stock_on_hand');
  assert.equal(oneDay.verification.laterCause,'stockout');
  const budget=await run('trafficStock',{maxFollowUpQueries:0});
  assert.equal(budget.verification.status,'insufficient');
  assert.equal(budget.queriedMetrics.length,2);
});

test('M5: quoted optional reads can swap order while the verifier, policy, budget and mandatory evidence stay fixed',async()=>{
  const cheapPrice=await run('earlyPrice',{metricCosts:{price:1,promotion_active:7}});
  const cheapPromo=await run('earlyPrice',{metricCosts:{price:7,promotion_active:1}});
  const fixed=await run('earlyPrice',{metricCosts:{price:1,promotion_active:7},queryOrder:'fixed'});
  assert.ok(cheapPrice.queriedMetrics.indexOf('price')>=0);
  assert.equal(cheapPrice.queriedMetrics.includes('promotion_active'),false);
  assert.ok(cheapPromo.queriedMetrics.indexOf('price')>cheapPromo.queriedMetrics.indexOf('promotion_active'));
  assert.equal(fixed.queriedMetrics.at(-1),'price');
  for(const report of [cheapPromo,cheapPrice,fixed]){
    assert.equal(report.ranking[0]?.cause,'price_or_promotion_change');
    assert.equal(report.verification.status,'supported');
    assert.ok(report.queriedMetrics.length<=6);
  }
  await assert.rejects(run('traffic',{metricCosts:{price:NaN}}),/cost/i);
  await assert.rejects(run('conversion',{queryOrder:'garbage' as any}),/order/i);
});
test('M4/5: precise chronology is explained only when present in the answer budget, and the control can still be replayed',async()=>{
  const out=await run('latePrice');
  assert.equal(out.verification.status,'supported');
  assert.equal(out.verification.timing?.outcome,'before_offer');
  const msg=answerFromReport(out,'什么原因');
  assert.match(msg.answer,/调价|价格/);
  assert.ok(msg.referenceIds.length>0);
  const old=await run('latePrice',{diagnosticControls:{...DEFAULT_DIAGNOSTIC_CONTROLS,timeline:false,adaptive:false}});
  assert.equal(old.verification.timing,undefined);
  assert.notEqual(old.verification.status,'supported');
});
test('a strong period average with unknown onset cannot confirm an offer as the first cause',async()=>{
  for(const {input,prices} of corpus.filter(x=>x.label.scenario==='priceGap')){
    const r=await diagnoseWithTools(input.diagnosisCase,createJsonReadOnlyTools(input),{metricCosts:prices});
    assert.notEqual(r.verification.status,'supported');
    for(const item of r.evidence.filter(e=>e.cause==='price_or_promotion_change'&&e.polarity==='supports')){
      assert.equal(item.temporalRole,'uncertain');
      assert.ok(item.salesDropDay);
      assert.ok(item.observationIds.some(id=>r.observations.find(o=>o.observationId===id)?.metric==='units_sold'));
    }
    assert.match(r.verification.reason,/起跌|初跌/);
    assert.match(answerFromReport(r,'还需要什么数据').answer,/起跌|初跌/);
  }
});
