import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import type {Metric} from '../src/domain/contracts.ts';
import {casesFor} from '../scripts/market/generate.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {reviewDirection} from '../scripts/direction/signal.js';
import {addOrders,runPair,type Initial} from '../scripts/direction/read.ts';

const allowed=new Set<Metric>(['paid_orders']);
function sample(){
  const {input}=casesFor('confirmation',0)[0]!;
  for(const row of input.observations){
    const now=row.observedDate>=input.diagnosisCase.anomalyWindow.start;
    if(row.metric==='stock_on_hand')row.value=40;
    if(row.metric==='units_sold'||row.metric==='paid_orders')row.value=now?10:40;
    if(row.metric==='visitors')row.value=now?100:200;
  }
  const version=versionOf(input),tools=createSnapshotReadTools(input,version);
  const read:Metric[]=['units_sold','visitors','stock_on_hand'];
  const initial:Initial={diagnosisCase:input.diagnosisCase,observations:input.observations.filter(r=>read.includes(r.metric)),
    queriedMetrics:read,verification:{status:'supported'} as Initial['verification'],
    ranking:[{cause:'traffic_decline',score:.82}] as Initial['ranking']};
  let attempts=0;
  const route=tools.routing!.routes[0]!,query=route.adapter.queryMetric.bind(route.adapter);
  route.adapter.queryMetric=(m,s)=>{attempts++;return query(m,s)};
  return {tools,initial,version,attempts:()=>attempts,route};
}
test('D14/D15: an extra order call is gated, charged only when sent, preserves original state, and cannot be repeated',async()=>{
  const {tools,initial,version,attempts}=sample(),prior=structuredClone(initial);
  assert.equal(reviewDirection(initial).askOrders,true);
  const reply=await addOrders(initial,tools,version,allowed);
  assert.equal(reply.state,'read');assert.equal(reply.calls,1);assert.equal(attempts(),1);
  assert.deepEqual(initial,prior);
  assert.deepEqual(reply.report.queriedMetrics,[...initial.queriedMetrics,'paid_orders']);
  assert.equal(reviewDirection(reply.report).stable.joint,true);
  const again=await addOrders(reply.report,tools,version,allowed);
  assert.equal(again.calls,0);assert.equal(attempts(),1);
});
test('D15: denied, high risk, old snapshot, insufficient budget, and a known order gap never bypass M3',async()=>{
  for(const reason of ['denied','approval','wrong','budget','already','not eligible']){
    const {initial,tools,version,attempts}=sample();
    if(reason==='approval')tools.queryPolicy=()=>({businessRisk:1,prerequisiteMet:true});
    if(reason==='budget')initial.queriedMetrics.push('price','promotion_active','visitors');
    if(reason==='already')initial.queriedMetrics.push('paid_orders');
    if(reason==='not eligible')initial.ranking[0]!.cause='stockout';
    const r=await addOrders(initial,tools,reason==='wrong'?'f'.repeat(64):version,reason==='denied'?new Set():allowed);
    assert.equal(r.calls,0,reason);assert.equal(attempts(),0,reason);
    assert.equal(r.report,initial);
    if(reason==='approval')assert.equal(r.state,'request_approval');
  }
});
test('D15: count a failed call and disregard observations returned for another product, query or version',async()=>{
  for(const reason of ['drift','foreign','duplicate','wrong metric','timestamp','throw']){
    const {tools,version,initial,route,attempts}=sample();
    const read=route.adapter.queryMetric;
    route.adapter.queryMetric=async(m,s)=>{
      const rows=await read(m,s);
      if(reason==='drift')route.version=()=>version+'x';
      if(reason==='foreign')rows[0]!.storeId='other';
      if(reason==='duplicate')rows[1]!.observationId=initial.observations[0]!.observationId;
      if(reason==='wrong metric')rows[1]!.metric='visitors';
      if(reason==='timestamp')rows[2]!.fetchedAt='not a timestamp';
      if(reason==='throw')throw Error();
      return rows;
    };
    const r=await addOrders(initial,tools,version,allowed);
    assert.equal(attempts(),1,reason);assert.equal(r.calls,1);
    assert.equal(r.state,'unverified',reason);assert.equal(initial,r.report);
  }
});
test('D21/D22: existing scored cases must reproduce both exact baselines without giving the executor labels',async()=>{
  const original=JSON.parse(await readFile('eval/results/market-confirmation.json','utf8'));
  for(const {input,costs} of casesFor('confirmation',0)){
    const row=await runPair(input,costs),locked=original.rows.find((r:any)=>r.id===row.id);
    for(const [key,old] of [['full','allTimeline'],['adaptive','adaptive4']] as const){
      const {decision,reads,score}=row[key];
      assert.deepEqual({decision,reads,score},locked.cells[old]);
      assert.ok(reads.length<=6);
    }
    assert.equal(JSON.stringify(row).includes('scenario'),false);
    if(row.extra)assert.equal(row.extra.reads,row.adaptive.reads+'o');
  }
});
