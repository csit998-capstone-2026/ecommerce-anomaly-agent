import {test} from 'node:test';
import assert from 'node:assert/strict';
import {METRIC_UNITS} from '../src/domain/contracts.ts';
import {reviewDirection} from '../scripts/direction/signal.js';

const iso=(n:number)=>new Date(Date.parse('2026-11-02')+86400000*n).toISOString().slice(0,10);
function report(edit:(n:number)=>object=()=>({}),width=14,before=14){
  const scope={schemaVersion:1,caseId:'demo',skuId:'test',storeId:'one'};
  const obs:any[]=[];
  for(let n=-before;n<width;n++){
    const values={visitors:n<0?200:100,units_sold:n<0?40:10,paid_orders:n<0?40:10,
      stock_on_hand:80,...edit(n)};
    const observedDate=iso(n);
    for(const [metric,value] of Object.entries(values)){
      obs.push({...scope,observationId:'o'+obs.length,observedDate,value,source:'local',
        metric,unit:METRIC_UNITS[metric as keyof typeof METRIC_UNITS],status:'ok',sourceUpdatedAt:observedDate+'T22:00:00Z',
        fetchedAt:observedDate+'T23:00:00Z'});
    }
  }
  return {diagnosisCase:{...scope,baselineWindow:{start:iso(-before),end:iso(-1)},anomalyWindow:{start:iso(0),end:iso(width-1)}},
    queriedMetrics:['units_sold','visitors','stock_on_hand','paid_orders'],observations:obs,
    verification:{status:'supported'},ranking:[{cause:'traffic_decline'}]};
}
const late=(v:number)=>report(n=>n<0?{units_sold:20,paid_orders:20}:n<10?
  {visitors:v,units_sold:v/10,paid_orders:v/10}:{stock_on_hand:0,units_sold:0,paid_orders:0,visitors:v});
const one=(q:number)=>report(n=>n<0?{}:{units_sold:q,paid_orders:q});
test('D01/D09–D13: a joint review is reproducible across row order, duplicates and weeks of different lengths',()=>{
  const r=report(()=>({}),14,7),unchanged=structuredClone(r);
  const a=reviewDirection(r);
  assert.deepEqual(r,unchanged);assert.equal(a.status,'ready');
  assert.deepEqual(a.stable,{joint:true,late:false});assert.deepEqual(a.votes,{joint:7,late:0});
  assert.equal(a.full.drop,420);assert.equal(a.full.rateRatio,.5);assert.equal(a.full.visitRatio,.5);
  assert.equal(a.full.stockDays,14);assert.equal(a.checks.length,7);assert.equal(a.days.length,14);
  r.observations.reverse();r.observations.push({...r.observations[0],source:'ledger',observationId:'more'});
  assert.deepEqual(reviewDirection(r),a);
  r.ranking[0]!.cause='conversion_decline';
  assert.ok(reviewDirection(r).stable.joint);
  r.ranking[0]!.cause='stockout';assert.equal(reviewDirection(r).status,'other');
  r.ranking[0]!.cause='traffic_decline';r.verification.status='needs_review';
  assert.equal(reviewDirection(r).status,'other');
});
test('D02: stock on the last four days prevents extra sales, half is inclusive for the original recommendation',()=>{
  const a=reviewDirection(late(140));
  assert.deepEqual(a.stable,{joint:false,late:true});
  assert.equal(a.full.drop,140);assert.equal(a.full.gap,600);assert.equal(a.full.extra,60);
  assert.equal(a.full.stockDays,10);assert.equal(a.votes.late,7);
  assert.deepEqual(a.days.filter((d:any)=>d.zero).map((d:any)=>d.date),[10,11,12,13].map(iso));
  const b=reviewDirection(late(120));
  assert.equal(b.full.drop,160);assert.equal(b.full.extra,80);assert.equal(b.full.late,false);assert.equal(b.stable.late,false);
  const r=late(140);r.ranking[0]!.cause='conversion_decline';assert.equal(reviewDirection(r).stable.late,false);
  const recovered=report(n=>n<0?{units_sold:20,paid_orders:20}:n<4||n>=8?
    {visitors:140,units_sold:14,paid_orders:14}:{stock_on_hand:0,units_sold:0,paid_orders:0});
  assert.equal(reviewDirection(recovered).full.late,false);
});
test('D11/D13: require the full signal and at least six weekday deletions, including exact threshold and small orders',()=>{
  const concentrated=report(n=>{
    const k=n%7<2?14:18;
    return n<0?{}:{paid_orders:k,units_sold:k};
  });
  const r=reviewDirection(concentrated);
  assert.equal(r.full.joint,true);assert.equal(r.votes.joint,5);assert.equal(r.stable.joint,false);
  assert.deepEqual(r.checks.filter((c:any)=>!c.joint).map((c:any)=>c.weekday),[1,2]);
  assert.equal(reviewDirection(one(17)).stable.joint,true);
  assert.equal(reviewDirection(one(18)).stable.joint,false);
  const few=report(n=>n<0?{units_sold:2,paid_orders:2}:{units_sold:1,paid_orders:1},7,7);
  assert.equal(reviewDirection(few).full.joint,false);
  const exactly=report(n=>n<0?{}:{visitors:170,paid_orders:15,units_sold:15});
  assert.equal(reviewDirection(exactly).stable.joint,true);
  const scaled=structuredClone(exactly);
  for(const row of scaled.observations)row.value*=40_000_000_000_000;
  const exact=reviewDirection(scaled);
  assert.equal(exact.stable.joint,true);
  for(const row of scaled.observations)if(row.metric==='visitors'&&row.observedDate===iso(0))row.value++;
  assert.equal(reviewDirection(scaled).stable.joint,false);
});
test('D09/D14: unavailable orders do not become a conversion finding, conflicting stock and missing days stay unverified',()=>{
  const input=report();
  input.queriedMetrics.pop();
  const subset=structuredClone(input);
  subset.observations=subset.observations.filter(r=>r.metric!=='paid_orders');
  const r=reviewDirection(subset);
  assert.equal(r.orders,'unread');assert.equal(r.askOrders,true);assert.equal(r.stable.joint,false);
  assert.equal(r.full.rateRatio,null);
  assert.equal(reviewDirection(input).status,'scope');
  const missing=report();
  Object.assign(missing.observations[2],{status:'missing',value:null,sourceUpdatedAt:null});
  const m=reviewDirection(missing);
  assert.equal(m.orders,'incomplete');assert.equal(m.askOrders,false);assert.equal(m.stable.joint,false);
  assert.equal(reviewDirection(report(()=>({}),13)).status,'window');
  assert.equal(reviewDirection(report(()=>({}),63)).status,'window');
  assert.equal(reviewDirection(report(n=>n===2?{stock_on_hand:0}:{})).status,'inventory');
  assert.equal(reviewDirection(report(n=>n===1?{visitors:0}:{})).status,'visitors');
  assert.equal(reviewDirection(report(n=>n===2?{paid_orders:11}:{})).status,'inconsistent');
  const conflict=report();
  conflict.observations.push({...conflict.observations[1],value:45,source:'late',observationId:'z'});
  assert.equal(reviewDirection(conflict).status,'quality');
  for(const [change,expected] of [[{status:'error',value:null},'quality'],[{sourceUpdatedAt:'2025-01-02T01:00:00Z'},'quality'],
    [{unit:'CNY'},'quality'],[{skuId:'another'},'scope'],[{value:3.5},'quality']] as const){
    const a=report();Object.assign(a.observations[0],change);assert.equal(reviewDirection(a).status,expected);
  }
});
test('D12/D14: do not spend a call after an independent stock warning and do not rely on a partial week',()=>{
  const a=late(140);
  a.observations=a.observations.filter(r=>r.metric!=='paid_orders');a.queriedMetrics.pop();
  const b=reviewDirection(a);
  assert.equal(b.orders,'unread');assert.equal(b.stable.late,true);assert.equal(b.askOrders,false);
  const short=report(n=>n>=5?{stock_on_hand:0,units_sold:0,paid_orders:0}:{});
  assert.equal(reviewDirection(short).status,'coverage');
  const none=report(n=>n>=0?{visitors:300,units_sold:45,paid_orders:45}:{});
  assert.equal(reviewDirection(none).status,'no-decline');
  const stale=report();stale.observations.pop();
  assert.equal(reviewDirection(stale).status,'quality');
  const bad=report();bad.observations[2].value=205;
  assert.equal(reviewDirection(bad).status,'inconsistent');
});
