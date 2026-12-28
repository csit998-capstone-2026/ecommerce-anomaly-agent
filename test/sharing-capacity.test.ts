import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {createRunStore} from '../src/runtime/run-store.ts';
import {buildDashboard} from '../src/server.ts';
import {makeFixture} from '../src/data/fixtures.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {validOperations} from '../web/runtime-ui.js';
import {requestKey,closeRequest,releaseRequest,capacityRefusal} from '../web/receipts.js';

const {diagnosisCase,observations}=makeFixture('stockout',0);
const input={diagnosisCase,observations,synthetic:true},version=versionOf(input);
const http={counts:{total:0,active:0,responded:0,rejected:0,failed:0,disconnected:0}};
test('R159: bounded aliases leave the next fresh task possible, after all original TTLs pass and without anonymous requests',async t=>{
  for(const [maxRecords,maxKeys] of [[1,2],[1,5],[2,7],[20,4096]]){
    const store=createRunStore(buildDashboard,{maxRecords,maxKeys,keyRetentionMs:10});
    t.after(()=>store.stop());
    const run=store.submit(input,'owner',version,'reuse');
    const limit=maxKeys-maxRecords-1;
    for(let i=0;i<limit;i++)assert.equal(store.submit(input,'alias'+i,version,'reuse').runId,run.runId);
    assert.throws(()=>store.submit(input,'extra',version,'reuse'),{status:429,code:'SHARE_CAPACITY'});
    assert.throws(()=>store.submit(input,'owner','0'.repeat(64),'reuse'),{status:412});
    assert.throws(()=>store.submit({...input,synthetic:false},'owner'),{status:409});
    assert.equal(store.submit(input,'owner',version,'fresh').runId,run.runId);
    const before=store.operations();
    assert.equal(before.keys.retained,limit+1);
    assert.equal(before.counts.accepted,1);
    assert.equal(before.sharing.aliasLimit,limit);
    assert.equal(before.sharing.refused,1);
    assert.equal(before.counts.rejected,1);
    assert.equal(before.keys.rejected,0);
    assert.equal(validOperations({...before,http}),true);
    for(const patch of [{aliasLimit:limit+1},{refused:2},{refused:-1}]){
      assert.equal(validOperations({...before,http,sharing:{...before.sharing,...patch}}),false);
    }
    store.cancel(run.runId,run.runId);
    await wait(55);
    assert.equal(store.findReceipt({intentVersion:version},'owner').runId,run.runId);
    if(limit>0)assert.equal(store.findReceipt({intentVersion:version},'alias0').runId,run.runId);
    for(let i=0;i<maxRecords;i++){
      const next=store.submit(input,'next'+i,version,'fresh');
      assert.notEqual(next.runId,run.runId);
    }
    const after=store.operations();
    assert.equal(after.sharing.retainedAliases,0);
    assert.equal(after.keys.reclaimed,limit+1);
    assert.equal(after.keys.available,maxKeys-maxRecords);
    assert.equal(validOperations({...after,http}),true);
  }
});
test('R159/160: alias quota spans reports. An evicted key still protects its intent even when the alias quota is available',()=>{
  const store=createRunStore(buildDashboard,{maxRecords:2,maxKeys:6,keyRetentionMs:60000});
  const other={...input,provenance:'a different report'},v=versionOf(other);
  const one=store.submit(input,'owner',version,'reuse');
  store.submit(input,'a',version,'reuse');
  store.submit(other,'next',v,'reuse');
  for(const k of ['b','c'])store.submit(other,k,v,'reuse');
  for(const target of [input,other]){
    assert.throws(()=>store.submit(target,'extra',versionOf(target),'reuse'),{status:429,code:'SHARE_CAPACITY'});
  }
  store.cancel(one.runId,one.runId);
  store.submit(input,'extra',version,'fresh');
  assert.throws(()=>store.submit(input,'a',version,'reuse'),{status:410});
  assert.throws(()=>store.submit(other,'a',v,'reuse'),{status:409});
  assert.throws(()=>store.submit(other,'d',v,'reuse'),{status:429,code:'KEY_CAPACITY'});
  const now=store.operations();
  assert.equal(now.keys.available,0);
  assert.equal(now.keys.protected,2);
  assert.ok(now.keys.nextReleaseMs!>0);
  assert.equal(now.sharing.retainedAliases,2);
  assert.equal(now.sharing.refused,2);
  assert.equal(now.keys.rejected,1);
  assert.equal(validOperations({...now,http}),true);
  store.stop();
});
test('R161: a first refusal resolves the submission but a previously ambiguous one keeps its key',()=>{
  const denied={status:429,code:'SHARE_CAPACITY',requestId:'10000000-2222-3333-4444-555555555555'};
  const first=requestKey(version);
  assert.match(capacityRefusal(denied,version,first)!,/近期任务.*单独/);
  releaseRequest(version,first);
  const second=requestKey(version);
  assert.notEqual(first,second);
  releaseRequest(version,second);
  assert.equal(requestKey(version),second);
  assert.match(capacityRefusal(denied,version,second)!,/核对/);
  releaseRequest(version,second);
  assert.equal(requestKey(version),second);
  closeRequest(version,second);
});
