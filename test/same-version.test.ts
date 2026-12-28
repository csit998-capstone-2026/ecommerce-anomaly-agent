import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {createRunStore} from '../src/runtime/run-store.ts';
import {buildDashboard} from '../src/server.ts';
import {makeFixture} from '../src/data/fixtures.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {validOperations,operationsChange} from '../web/runtime-ui.js';

const {diagnosisCase,observations}=makeFixture('stockout',0);
const input={diagnosisCase,observations,synthetic:true};
const version=versionOf(input);
type Store=ReturnType<typeof createRunStore>;
async function done(store:Store,id:string){
  for(let attempts=0;attempts<500;attempts++){
    const row=store.get(id);
    assert.ok(row);
    if(row.finishedAt)return row;
    await wait(4);
  }
  throw Error('Task did not terminate');
}
test('R100: sharing requires both a version and a key. Default submissions stay independent',()=>{
  const store=createRunStore(buildDashboard);
  assert.throws(()=>store.submit(input,undefined,version,'reuse'),{status:428});
  assert.throws(()=>store.submit(input,'a',undefined,'fresh'),{status:428});
  for(const s of ['','','live','reuse, fresh',['reuse']] as const){
    assert.throws(()=>store.submit(input,'a',version,typeof s==='string'?s:[...s]),{status:400});
  }
  assert.throws(()=>store.submit(input,'a','0'.repeat(64),'reuse'),{status:412});
  assert.equal(store.operations().keys.retained,0);
  const a=store.submit(input,'a'),b=store.submit(input,'b',version,'reuse'),c=store.submit(input,'c');
  assert.equal(new Set([a,b,c].map(r=>r.runId)).size,3);
  store.stop();
});
test('R101/R102: one active job under capacity pressure. Independent aliases replay and expire with their own binding',async t=>{
  let runs=0;
  const hold=Promise.withResolvers<void>();
  t.after(()=>hold.resolve());
  const store=createRunStore(buildDashboard,{maxRecords:1,maxKeys:6,diagnose:async(c,a,o)=>{
    runs++;await hold.promise;return diagnoseWithTools(c,a,o);
  }});
  const original=store.submit(input,'a',version,'reuse');
  for(const key of ['b','c','d']){
    const joined=store.submit(input,key,version,'reuse');
    assert.equal(joined.runId,original.runId);
    assert.equal(joined.replayed,false);
    assert.equal(joined.reuse,'active');
    assert.equal(store.findReceipt({intentVersion:version},key).runId,original.runId);
    const second=store.submit(input,key,version,'fresh');
    assert.equal(second.runId,original.runId);
    assert.equal(second.replayed,true);
  }
  const changed={...input,provenance:'other'};
  assert.throws(()=>store.submit(changed,'b',versionOf(changed),'reuse'),{status:409});
  assert.throws(()=>store.submit(input,'other',version,'fresh'),{status:429,code:'CAPACITY'});
  hold.resolve();
  assert.equal((await done(store,original.runId)).status,'completed');
  assert.equal(runs,1);
  const late=store.submit(input,'late',version,'reuse');
  assert.equal(late.runId,original.runId);
  assert.equal(late.reuse,'report');
  assert.equal(store.submit(input,'b',version,'reuse').replayed,true);
  assert.throws(()=>store.submit(input,'full',version,'reuse'),{status:429,code:'SHARE_CAPACITY'});
  assert.equal(store.operations().keys.retained,5);
  assert.equal(store.operations().counts.accepted,1);
  assert.equal(store.operations().sharing.activeJoins,3);
  assert.equal(store.operations().sharing.reportJoins,1);
  assert.equal(store.operations().sharing.retainedAliases,4);
});
test('R102: a late alias does not extend the already expired owner protection. Both remain bound while retained',async()=>{
  const store=createRunStore(buildDashboard,{maxRecords:1,keyRetentionMs:120});
  const first=store.submit(input,'a',version,'reuse');
  await done(store,first.runId);await wait(160);
  assert.equal(store.submit(input,'a').runId,first.runId);
  assert.equal(store.submit(input,'late',version,'reuse').runId,first.runId);
  const next=store.submit(input,'refresh',version,'fresh');
  assert.notEqual(next.runId,first.runId);
  assert.throws(()=>store.findReceipt({intentVersion:version},'a'),{status:404});
  assert.throws(()=>store.findReceipt({intentVersion:version},'late'),{status:410});
  assert.throws(()=>store.submit(input,'late',version,'reuse'),{status:410});
  assert.equal(store.operations().sharing.retainedAliases,0);
  await done(store,next.runId);
  assert.equal(store.submit(input,'a',version,'reuse').runId,next.runId);
});
test('R101/R103: a later cancelled or failed run supersedes prior success. Shared cancellation is guarded atomically',async()=>{
  let runs=0;
  const store=createRunStore(buildDashboard,{diagnose:async(c,a,o)=>{
    if(++runs===2)throw Error('provider offline');
    return diagnoseWithTools(c,a,o);
  }});
  const first=store.submit(input,'a',version,'reuse');
  await done(store,first.runId);
  const second=store.submit(input,'two',version,'fresh');
  assert.equal(store.submit(input,'three',version,'reuse').runId,second.runId);
  for(const confirm of [undefined,'other',first.runId]){
    assert.throws(()=>store.cancel(second.runId,confirm),{status:409,code:'SHARED_RUN'});
    assert.equal(store.get(second.runId)?.status,'queued');
  }
  assert.equal(store.cancel(second.runId,second.runId).status,'cancelled');
  assert.equal(store.cancel(second.runId).status,'cancelled');
  const third=store.submit(input,'four',version,'reuse');
  assert.equal(third.reuse,undefined);
  assert.equal((await done(store,third.runId)).status,'failed');
  const fourth=store.submit(input,'five',version,'reuse');
  assert.equal(fourth.reuse,undefined);
  assert.equal(new Set([first,second,third,fourth].map(r=>r.runId)).size,4);
  assert.equal((await done(store,fourth.runId)).status,'completed');
  assert.equal(store.submit(input,'three',version,'reuse').status,'cancelled');
  assert.equal(store.submit(input,'six',version,'reuse').runId,fourth.runId);
  assert.throws(()=>store.cancel(fourth.runId),{status:409,code:'ALREADY_FINISHED'});
});
test('R101: late completion after a newer failure and eviction must not reactivate the older result',async t=>{
  const hold=Promise.withResolvers<void>();t.after(()=>hold.resolve());
  let order=0;
  const store=createRunStore(buildDashboard,{maxRecords:2,maxConcurrent:2,diagnose:async(c,a,o)=>{
    const seq=++order;
    if(seq===1)await hold.promise;
    if(seq===2)throw Error('outage');
    return diagnoseWithTools(c,a,o);
  }});
  const first=store.submit(input,'old',version,'reuse');
  const latest=store.submit(input,'later',version,'fresh');
  assert.equal((await done(store,latest.runId)).status,'failed');
  const normal=store.submit(input,'independent');
  assert.equal(store.get(latest.runId),null);
  hold.resolve();
  await done(store,first.runId);await done(store,normal.runId);
  const next=store.submit(input,'new',version,'reuse');
  assert.notEqual(next.runId,first.runId);
  assert.equal(next.reuse,undefined);
  await done(store,next.runId);
});
test('R105: joined work and ready report hits are incremental even without a newly executed job',()=>{
  const store=createRunStore(buildDashboard);
  const previous=store.operations();
  const current={...previous,sharing:{activeJoins:1,reportJoins:2,guardedCancels:1,retainedAliases:3}};
  assert.match(operationsChange(previous,current),/加入.*1.*同版报告.*2/);
  assert.throws(()=>operationsChange(current,previous));
});

test('R105: reconcile extra receipt keys against retained jobs, without confusing aliases and replays',()=>{
  const store=createRunStore(buildDashboard);
  for(const k of ['a','b','c','c'])store.submit(input,k,version,'reuse');
  const ops={...store.operations(),http:{counts:{total:0,active:0,responded:0,rejected:0,failed:0,disconnected:0}}};
  assert.equal(ops.counts.accepted,1);
  assert.equal(ops.counts.replayed,1);
  assert.equal(ops.keys.retained,3);
  assert.equal(validOperations(ops),true);
  assert.equal(validOperations({...ops,sharing:{...ops.sharing,retainedAliases:1}}),false);
  assert.equal(validOperations({...ops,sharing:{...ops.sharing,retainedAliases:3}}),false);
  assert.equal(validOperations({...ops,sharing:{...ops.sharing,activeJoins:-1}}),false);
  store.stop();
});
