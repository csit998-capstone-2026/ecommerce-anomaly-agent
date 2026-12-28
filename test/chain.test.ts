import {test} from 'node:test';
import assert from 'node:assert/strict';
import {casesFor} from '../scripts/market/generate.ts';
import {register,plan,slots,provider} from '../scripts/chain/plan.ts';
import {auditCalls,checkAnswers,checkLedger} from '../scripts/chain/check.ts';
import {versionOf} from '../src/runtime/requests.ts';

test('R373–376: fixed 39 cases per budget; the two cases with no follow-up cannot enter a follow-up intervention',async()=>{
  const inputs=await register();
  assert.equal(new Set(inputs.map(i=>i.input.diagnosisCase.caseId)).size,39);
  assert.deepEqual(slots,[0,32,1024]);
  const cells=inputs.flatMap(p=>plan(p));
  assert.equal(cells.length,306);
  assert.equal(cells.filter(x=>x.paired).length,115);
  for(const r of inputs){
    const conditions=plan(r);
    assert.equal(conditions.length,r.next?8:5);
    const no=conditions.find(p=>p.mode==='approval');
    assert.equal(no?.focus[0],r.next);
    assert.equal(conditions.find(p=>p.mode==='together')!.focus.length,2);
  }
});

test('R374–376: a removed row exists only in the controlled return, the approved fallback and parent are intact',async()=>{
  const sample=casesFor('development',0)[0]!.input;
  const v=versionOf(sample);
  const index=provider(sample,v,{mode:'early',focus:['units_sold'],paired:true},'local');
  const [first,second]=index.tools.routing!.routes;
  assert.equal((await first!.adapter.queryMetric('units_sold')).length,27);
  assert.equal((await second!.adapter.queryMetric('units_sold')).length,28);
  assert.equal((await first!.adapter.queryMetric('visitors')).length,28);
  assert.equal(versionOf(sample),v);
  assert.deepEqual(index.events.map(e=>[e.path,e.damaged]),[['index',true],['scan',false],['index',false]]);
  const closed=provider(sample,v,{mode:'blocked',focus:['units_sold'],paired:false},'local');
  assert.equal(closed.tools.routing!.routes[1]!.adapter.queryPolicy('units_sold').businessRisk,1);
  assert.throws(()=>closed.tools.routing!.routes[1]!.adapter.queryMetric('units_sold'));
});

test('R377/R381: a citation must point to selected in-scope evidence with its original rows',()=>{
  const scope={caseId:'c',storeId:'s',skuId:'i',baselineWindow:{start:'2026-01-01',end:'2026-01-02'},
    anomalyWindow:{start:'2026-03-01',end:'2026-03-02'}};
  const report:any={diagnosisCase:scope,runId:'r',inputVersion:'v',context:{items:[{id:'e'}]},
    evidence:[{caseId:'c',evidenceId:'e',cause:'traffic_decline',polarity:'contradicts',observationIds:['a']}],
    observations:[{...scope,observationId:'a',observedDate:'2026-01-01'}]};
  const replies=Array.from({length:3},()=>({mode:'local-report',answer:'记录',runId:'r',inputVersion:'v',referenceIds:['e']}));
  assert.deepEqual(checkAnswers(report,replies).counts,[1,1,1]);
  for(const change of [
    (x:any)=>x.context.items.length=0,(x:any)=>x.observations[0].skuId='other',
    (x:any)=>x.observations[0].observedDate='2026-02-02',(x:any)=>x.evidence[0].polarity='supports',
    (x:any)=>x.observations.length=0,(x:any)=>x.inputVersion='other',(x:any)=>x.runId='other',
    (x:any)=>x.evidence.push(x.evidence[0]),(x:any)=>x.observations.push(x.observations[0]),
  ]){
    const faulty=structuredClone(report);change(faulty);
    assert.throws(()=>checkAnswers(faulty,replies),undefined,change.toString());
  }
  assert.throws(()=>checkAnswers(report,replies.slice(1)));
});

test('R379/R381: route, receipt, physical and integrity totals cannot be silently dropped',()=>{
  const expected={tasks:1,completed:1,failed:0,reads:3,blocked:0,repairs:1,index:2,scan:1,rejected:1,recovered:1};
  const ops:any={counts:{accepted:1,completed:1,failed:0,cancelled:0,replayed:1,reads:3,blocked:0,repairs:1},
    receipts:{found:1},adapters:{calls:3,active:0,routes:{index:2,scan:1,adapter:0}},
    integrity:{checked:3,verified:2,rejected:1,recovered:1,reasons:{length:1}}};
  checkLedger(ops,expected);
  for(const change of [
    (r:any)=>r.counts.accepted++,(r:any)=>r.counts.replayed--,(r:any)=>r.adapters.calls--,
    (r:any)=>r.adapters.routes.scan--,(r:any)=>r.counts.reads++,(r:any)=>r.integrity.rejected--,
    (r:any)=>r.receipts.found--,(r:any)=>r.integrity.verified--,(r:any)=>r.adapters.active++,
  ]){
    const edited=structuredClone(ops);change(edited);
    assert.throws(()=>checkLedger(edited,expected),undefined,change.toString());
  }
});

test('R381/R397: match physical attempts to task events in order, audit approvals without counting a read',()=>{
  const c={mode:'blocked',focus:['units_sold'],paired:false} as const;
  const calls=[{metric:'units_sold',path:'index',damaged:true,cost:29},{metric:'visitors',path:'index',damaged:false,cost:29}] as const;
  const run={status:'failed',failureCode:'inconsistent',integrity:{checked:2,verified:1,rejected:1,recovered:0,unresolved:1},
    progress:{blocked:1,reads:2,repairs:1},readTrail:{omitted:0,entries:[
      {n:1,metric:'units_sold',route:'index',state:'mismatch',us:0},
      {n:2,metric:'visitors',route:'index',state:'verified',us:250},
      {n:3,metric:'units_sold',route:null,state:'approval',us:null}]}};
  const check=(x:unknown)=>auditCalls({...c,focus:[...c.focus]},'local',x,[...calls]);
  const result=check(run);
  assert.equal(result.reads,2);
  for(const alter of [
    (x:any)=>delete x.readTrail,(x:any)=>x.readTrail.entries.reverse(),(x:any)=>x.readTrail.entries[0].n++,
    (x:any)=>x.readTrail.omitted++,(x:any)=>x.readTrail.entries[1].route='scan',(x:any)=>x.readTrail.entries[1].us=-1,
    (x:any)=>x.readTrail.entries[0].state='verified',(x:any)=>x.readTrail.entries[2].state='blocked',
    (x:any)=>x.readTrail.entries[2].us=0,(x:any)=>x.readTrail.entries[1].metric='units_sold',
    (x:any)=>x.readTrail.entries[2].metric='visitors',(x:any)=>x.readTrail.entries[0].sensitive='secret',
    (x:any)=>x.readTrail.entries[2].route='scan',(x:any)=>x.readTrail.entries.pop(),
  ]){
    const changed=structuredClone(run);
    alter(changed);assert.throws(()=>check(changed),undefined,alter.toString());
  }
});
