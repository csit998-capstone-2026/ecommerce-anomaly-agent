import {test} from 'node:test';
import assert from 'node:assert/strict';
import {calibrate,decide,measure,totals,adopt,saveCost,checks,intervals,type Trial} from '../scripts/direction/judge.ts';
import type {Cell} from '../scripts/direction/read.ts';

const costs={units_sold:1,visitors:1,stock_on_hand:3,paid_orders:5,price:2,promotion_active:1};
const signals={tag:'ready',orders:'ok',joint:false,late:false,dualVotes:0,stockVotes:0,ask:false,possible:false};
const active={...signals,joint:true,dualVotes:7},plan={...signals,ask:true,possible:true,orders:'unread'};
const frame=(s=signals,reads='uvso',score=.7):Cell=>({reads,decision:'traffic_decline',score,signals:{...s}});
function trial():Trial{
  return {id:'test',full:frame(active,'uvospm'),adaptive:frame(plan,'uvs'),extra:frame(active),
    costs,primary:'defer',loose:'traffic_decline',product:0,stratum:0,scenario:'joint'};
}
const cuts={full:'keep',adaptive:'keep'} as const;
test('D21–D23: all branches keep their denominators, costs and read order, and never access an unrequested order',()=>{
  const x=trial();
  const a=measure(x,cuts);
  assert.equal(a.adaptive.correct,0);assert.equal(a.adaptive.wrong,1);assert.equal(a.adaptive.reads,3);
  assert.equal(a.adaptive.cost,5);assert.equal(a.selected.correct,1);assert.equal(a.selected.cost,10);
  assert.equal(a.selected.extra,1);assert.equal(a.selected.changed,1);
  assert.equal(a.fullGuard.correct,1);assert.equal(a.fullLate.correct,0);assert.equal(a.fullDual.correct,1);
  assert.equal(a.fullGuard.cost,13);
  const loose=measure(x,cuts,true);
  assert.equal(loose.selected.missed,1);assert.equal(loose.adaptive.correct,1);assert.equal(loose.fullGuard.missed,1);
  x.adaptive.signals.ask=false;
  assert.equal(measure(x,cuts).selected.reads,3);assert.equal(measure(x,cuts).allOrders.reads,4);
  assert.equal(measure(x,cuts).selected.correct,0);
  x.extra!.signals.dualVotes=5;
  assert.equal(decide(x,'allOrders',cuts).choice,'traffic_decline');
  x.adaptive.signals.ask=true;
  assert.equal(decide(x,'selectedRaw',cuts).choice,'defer');
  assert.equal(decide(x,'selected',cuts).choice,'traffic_decline');
  assert.equal(decide(x,'fullCut',{...cuts,full:.7}).choice,'traffic_decline');
  assert.equal(decide(x,'fullCut',{...cuts,full:.71}).choice,'defer');
  x.full.decision='stockout';
  assert.equal(decide(x,'fullCut',{...cuts,full:'block'}).choice,'stockout');
});
test('D21: fit a conservative threshold on development only, tied decisions use stated tie order',()=>{
  const a=trial(),b=trial();b.primary='traffic_decline';b.full.score=.9;b.adaptive.score=.91;
  assert.deepEqual(calibrate([a,b]),{full:.9,adaptive:.91});
  assert.deepEqual(calibrate([a]),{full:'block',adaptive:'block'});
  assert.deepEqual(calibrate([b]),cuts);
  assert.throws(()=>calibrate([]));
  const combined=totals([a,b],cuts);
  assert.equal(combined.n,2);assert.equal(combined.eligible,1);
  assert.equal(combined.methods.full.stated,2);assert.equal(combined.methods.full.hit,1);
  assert.equal(combined.methods.full.precision,.5);assert.equal(combined.methods.full.coverage,1);
  assert.equal(combined.methods.fullGuard.precision,null);
  assert.equal(combined.methods.fullGuard.coverage,0);
});
test('D24/D25: a single failed control or missed-order allowance cannot be hidden by lower expenditure',()=>{
  const good={correct:75,wrong:3,missed:12,reads:18,cost:30};
  const old={...good,correct:71,wrong:5,missed:10,reads:21,cost:40};
  assert.ok(adopt(good,old,old,old,100));
  assert.equal(adopt(good,old,old,old,99),false);
  assert.equal(adopt(good,old,good,old,100),false);
  assert.equal(adopt(good,old,old,good,100),false);
  assert.ok(saveCost(good,old));
  for(const patch of [{cost:40},{wrong:6},{correct:70},{reads:21}])assert.equal(saveCost({...good,...patch},old),false);
});
test('D23/D26: group all scenarios of the same product and reject forged order edges',()=>{
  const x=trial();
  checks(x);
  for(const f of [
    (y:Trial)=>delete y.extra,
    (y:Trial)=>y.full.reads='uvso',
    (y:Trial)=>y.adaptive.reads='uvsspo',
    (y:Trial)=>y.extra!.decision='stockout',
    (y:Trial)=>y.adaptive.signals.possible=false,
    (y:Trial)=>y.full.signals.dualVotes=8,
    (y:Trial)=>y.adaptive.score=NaN,
    (y:Trial)=>y.costs.paid_orders=-1
  ]){const copy=structuredClone(x);f(copy);assert.throws(()=>checks(copy))}
  const cases=Array.from({length:24},(_,p)=>Array.from({length:18},(_,e)=>({
    ...x,product:p,stratum:p%12,primary:(p<12?'defer':'traffic_decline') as Trial['primary'],id:p+'-'+e
  }))).flat();
  const result=intervals(cases,cuts);
  assert.deepEqual(result,intervals(cases,cuts));
  assert.ok(result.fullGuard.correct[0]<-30&&result.fullGuard.correct[1]>30);
  assert.deepEqual(result.selected.extra,[1,1]);
  assert.throws(()=>intervals(cases.slice(0,-1),cuts));
});
