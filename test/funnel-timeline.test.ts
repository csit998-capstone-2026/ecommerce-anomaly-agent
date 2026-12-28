import { test } from 'node:test';
import assert from 'node:assert/strict';
import { challenge } from '../scripts/operator-corpus.ts';
import { rankCauses } from '../src/algorithms/ranking.ts';
import { verifyConclusion } from '../src/algorithms/verification.ts';
import { inspectFunnel, screenFunnel } from '../src/algorithms/funnel-timeline.ts';
import { DEFAULT_DIAGNOSTIC_CONTROLS, METRIC_UNITS,type Metric,type Observation } from '../src/domain/contracts.ts';

const samples=[...challenge('development')];
function sample(name:string){
  return structuredClone(samples.find(x=>x.label.scenario===name)!);
}
function full(name:string,enabled=true){
  const {input,label}=sample(name);
  const d=input.diagnosisCase,rows=input.observations;
  const options={diagnosticControls:{...DEFAULT_DIAGNOSTIC_CONTROLS,timeline:enabled}};
  const {evidence,ranking}=rankCauses(d,rows,options);
  const verdict=verifyConclusion(d,rows,evidence,ranking,Object.keys(METRIC_UNITS) as Metric[],options);
  return {verdict,evidence,ranking,label};
}

test('M4 same weekday arithmetic distinguishes a verified joint onset from sequential or supply-driven falls',()=>{
  for(const {input,label} of samples){
    const result=inspectFunnel(input.diagnosisCase,input.observations);
    if(label.scenario==='coincide'){
      assert.equal(result?.timing.outcome,'joint');
      assert.equal(result?.timing.start,label.onset);
      assert.ok(result!.timing.trafficRatio<=.85);
      assert.ok(result!.timing.conversionRatio<=.85);
    }
    if(['shortage','basket','trafficStock','conversionStock','missingStock','missingOrders',
        'trafficConversion','promoEnd','earlyPrice','zeroBase','priceGap','weeklyLow'].includes(label.scenario)){
      assert.equal(result,undefined,label.scenario);
    }
  }
});
test('M4 price after a documented fall does not erase earlier evidence or earn double credit',()=>{
  const {verdict,evidence,ranking,label}=full('latePrice');
  assert.equal(verdict.status,'supported');
  assert.equal(verdict.timing?.outcome,'before_offer');
  assert.equal(verdict.timing?.eventDay,label.late);
  assert.equal(ranking[0].cause,'conversion_decline');
  const support=evidence.filter(e=>e.cause==='conversion_decline'&&e.polarity==='supports');
  assert.equal(support.length,1);
  assert.ok(support[0].timing);
  assert.equal(evidence.some(e=>e.cause==='price_or_promotion_change'&&e.polarity==='contradicts'),true);
  assert.equal(full('latePrice',false).verdict.timing,undefined);
  assert.ok(!full('earlyPrice').verdict.timing);
});
test('M4 joint interpretations require two separately traceable supports, never a forced winner',()=>{
  const {verdict,evidence}=full('coincide');
  assert.equal(verdict.status,'insufficient');
  assert.equal(verdict.timing?.outcome,'joint');
  assert.match(verdict.reason,/同[步时]|同期/);
  assert.deepEqual(evidence.filter(e=>e.timing?.outcome==='joint').map(e=>e.cause).sort(),
    ['conversion_decline','traffic_decline']);
});

test('M4 cannot infer chronology through masked dates, weak denominator, duplicate conflicts or a competing offer',()=>{
  const {input,label}=sample('latePrice');
  const {observations:rows,diagnosisCase:d}=input;
  const hit=inspectFunnel(d,rows);
  assert.equal(hit?.timing.outcome,'before_offer');
  assert.deepEqual(inspectFunnel(d,rows.toReversed()),hit);
  assert.deepEqual(inspectFunnel(d,[...rows,{...rows[0],observationId:'copy',source:'copy'}])?.timing,hit?.timing);
  const at=(r:Observation,m:Metric)=>r.observedDate===label.onset&&r.metric===m;
  for(const metric of Object.keys(METRIC_UNITS) as Metric[]){
    const picked=rows.find(r=>at(r,metric))!;
    assert.equal(inspectFunnel(d,rows.filter(r=>!at(r,metric))),undefined,metric);
    assert.equal(inspectFunnel(d,rows.map(r=>at(r,metric)?{...r,sourceUpdatedAt:'2002-01-01T00:00:00Z'}:r)),undefined,metric);
    assert.equal(inspectFunnel(d,[...rows,{...picked,source:'second',observationId:'diff',value:picked.value===0?1:0}]),undefined,metric);
  }
  for(const low of [0,1,5]){
    assert.equal(inspectFunnel(d,rows.map(r=>r.metric==='visitors'?{...r,value:low}:r)),undefined);
  }
  assert.equal(inspectFunnel(d,rows.map(r=>r.metric==='promotion_active'&&r.observedDate<label.onset?{...r,value:1}:r)),undefined);
  assert.equal(inspectFunnel(d,rows.filter(r=>!(r.observedDate===label.late&&r.metric==='price'))),undefined);
});
test('M4 high-quality screen uses only read metrics, finds a sales residual, and separates it from zero-sale dates',()=>{
  for(const {input,label} of samples){
    const data=input.observations.filter(r=>['visitors','units_sold'].includes(r.metric));
    const scan=screenFunnel(input.diagnosisCase,data);
    if(['coincide','missingOrders'].includes(label.scenario))assert.ok(scan.unexplained, label.scenario);
    if(['trafficStock','conversionStock','shortage'].includes(label.scenario))assert.ok(scan.zeroWithTraffic,label.scenario);
    if(['traffic','steady','weeklyLow'].includes(label.scenario))assert.ok(!scan.unexplained,label.scenario);
  }
});
