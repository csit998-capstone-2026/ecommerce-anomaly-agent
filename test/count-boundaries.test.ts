import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rankCauses} from '../src/algorithms/ranking.ts';
import {screenFunnel,inspectFunnel} from '../src/algorithms/funnel-timeline.ts';
import {inspectOrders} from '../src/algorithms/order-accounting.ts';
import {borderline,countDataset,dateOf} from './count-fixtures.ts';

test('R263–264: 63 is exactly 85 percent of 1260 / 17, not an early hit',()=>{
  const {diagnosisCase,observations}=borderline();
  assert.ok(1260/17*.85>63);
  const duplicates=observations.filter(r=>r.observedDate===dateOf(3)).map(r=>({...r,
    observationId:r.observationId+'b',source:'alternate'}));
  for(const rows of [observations,observations.toReversed(),[...duplicates,...observations]]){
    const {evidence}=rankCauses(diagnosisCase,rows);
    const flow=evidence.find(e=>e.cause==='traffic_decline')!;
    assert.equal(flow.salesDropDay,dateOf(18));
    assert.equal(flow.eventDay,dateOf(17));
    assert.ok(!evidence.some(e=>e.salesDropDay&&e.salesDropDay!==dateOf(18)));
  }
});
test('R264: inclusive ten percent support with a strict first day for visitors and paired conversion',()=>{
  const conversion=countDataset(7,()=>[30,30,10],[[10,30,9],[10,30,9]]);
  const evidence=rankCauses(conversion.diagnosisCase,conversion.observations).evidence;
  const change=evidence.find(e=>e.cause==='conversion_decline')!;
  assert.equal(change.polarity,'supports');
  assert.equal(change.eventDay,undefined);
  const visits=countDataset(3,i=>[100,i?17:16,10],[[50,15,6],[50,12,6]]);
  const traffic=rankCauses(visits.diagnosisCase,visits.observations).evidence.find(e=>e.cause==='traffic_decline')!;
  assert.equal(traffic.eventDay,dateOf(4));
});
test('R265: sustained threshold includes equality, and missing inputs cannot bridge two days',()=>{
  const joint=countDataset(7,()=>[40,34,8],[[13,10,2],[13,10,2]]);
  assert.ok((2/10)/(8/34)>.85);
  const review=inspectFunnel(joint.diagnosisCase,joint.observations);
  assert.equal(review?.timing.outcome,'joint');
  assert.equal(review?.timing.conversionRatio,.85);
  assert.equal(inspectFunnel(joint.diagnosisCase,joint.observations.filter(r=>r.observationId!=='visitors7')),undefined);
  const flow=countDataset(7,()=>[40,34,8],[[13,13,2],[13,13,2]]);
  assert.ok((13/40)/(13/34)>.85);
  assert.ok(screenFunnel(flow.diagnosisCase,flow.observations).unexplained);
  const justAbove=countDataset(7,()=>[40,34,8],[[13,10,3],[13,10,2]]);
  assert.equal(inspectFunnel(justAbove.diagnosisCase,justAbove.observations),undefined);
});
test('R266: a 10 percent decline in order volume qualifies as close to expected orders, never as a larger decline',()=>{
  const basket=countDataset(21,i=>[50,100,i<7?16:17],[[15,100,15],[15,100,15]]);
  const result=inspectOrders(basket.diagnosisCase,basket.observations);
  assert.equal(result?.outcome,'basket_change');
  assert.equal(result?.currentOrders,30);
  assert.equal(result?.expectedUnitsPerOrder,3);
  const gap=countDataset(21,i=>[50,100,i<7?16:17],[[42,170,15],[42,170,15],[0,100,0,null]]);
  assert.equal(inspectOrders(gap.diagnosisCase,gap.observations),undefined);
});
test('R263: boundary plus or minus one unit remains distinct above safe totals',()=>{
  const k=Math.floor(Number.MAX_SAFE_INTEGER/20);
  const f=countDataset(14,()=>[20*k,500,110],[[17*k,100,25],[17*k-1,100,25],[17*k+1,100,25]]);
  const support=rankCauses(f.diagnosisCase,f.observations).evidence.find(e=>e.cause==='traffic_decline');
  assert.equal(support?.salesDropDay,dateOf(15));
});
