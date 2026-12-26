import assert from 'node:assert/strict';
import {test} from 'node:test';
import {start} from './operator-service.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

test('R100–R104: distinct tabs, original-key retry and explicit fresh runs work together over HTTP',async t=>{
  const gate=Promise.withResolvers<void>();t.after(()=>gate.resolve());
  let executions=0;
  const {call,example,finished}=await start(t,{diagnose:async(c,a,o)=>{
    executions++;await gate.promise;
    return diagnoseWithTools(c,a,o);
  }});
  const version=(await call('/api/datasets/validate',example)).data.inputVersion;
  const send=(key:string,policy='reuse',data=example,v=version)=>call('/api/runs',data,
    {'X-Run-Policy':policy,'Idempotency-Key':key,'X-Input-Version':v});
  assert.equal((await call('/api/runs',example,{'X-Run-Policy':'reuse'})).status,428);
  assert.equal((await send('bad','duplicate')).status,400);
  for(const path of ['/api/diagnose-dataset','/api/datasets/validate','/api/runs/receipt']){
    const invalid=await call(path,example,{'X-Run-Policy':'reuse'});
    assert.equal(invalid.status,400);
    assert.equal(invalid.data.code,'INVALID_POLICY');
  }
  const pairs=await Promise.all(['a','b','b','a','c','c','c'].map(k=>send(k)));
  assert.ok(pairs.every(p=>p.status===202));
  assert.equal(new Set(pairs.map(p=>p.data.runId)).size,1);
  assert.equal(pairs.filter(p=>!p.data.replayed&&!p.data.reuse).length,1);
  assert.equal(pairs.filter(p=>p.data.replayed).length,4);
  const {runId,statusUrl}=pairs[0].data;
  for(const k of ['a','b','c']){
    const result=await call('/api/runs/receipt',{intentVersion:version},{'Idempotency-Key':k});
    assert.equal(result.data.runId,runId);
    assert.equal(result.data.inputVersion,version);
  }
  assert.equal((await call(statusUrl)).data.shared,true);
  const refused=await call(statusUrl+'/cancel',{});
  assert.equal(refused.status,409);
  assert.equal(refused.data.code,'SHARED_RUN');
  assert.equal((await call(statusUrl+'/cancel',{}, {'X-Confirm-Shared':'wrong'})).status,409);
  assert.equal((await call(statusUrl+'/cancel',{}, {'X-Confirm-Shared':runId})).data.status,'cancelled');
  assert.equal((await call(statusUrl+'/cancel',{})).data.status,'cancelled');
  gate.resolve();
  const second=(await send('d')).data;
  assert.notEqual(second.runId,runId);
  const r=await finished(second.statusUrl);
  assert.equal(r.status,'completed');
  assert.equal(executions,2);
  const reuse=(await send('e')).data;
  assert.equal(reuse.runId,r.runId);
  assert.equal(reuse.reuse,'report');
  const fresh=(await send('f','fresh')).data;
  assert.notEqual(fresh.runId,r.runId);
  assert.equal((await send('g')).data.runId,fresh.runId);
  assert.equal((await send('c')).data.runId,runId);
  const changed={...example,provenance:'different'};
  const v=(await call('/api/datasets/validate',changed)).data.inputVersion;
  assert.equal((await send('h','reuse',changed)).status,412);
  const other=await send('h','reuse',changed,v);
  assert.notEqual(other.data.runId,fresh.runId);
  await finished(fresh.statusUrl);await finished(other.data.statusUrl);
  const ops=(await call('/api/operations')).data;
  assert.equal(ops.counts.accepted,4);
  assert.equal(ops.sharing.retainedAliases,4);
  assert.equal(ops.sharing.activeJoins+ops.sharing.reportJoins,4);
  assert.equal(ops.sharing.guardedCancels,2);
  assert.equal(ops.counts.replayed,5);
  assert.equal(executions,4);
});
test('R101: do not reuse an older snapshot when a supplement already exists',async t=>{
  const {call,finished}=await start(t);
  const input=(await call('/api/datasets/examples/gap')).data;
  const v=(await call('/api/datasets/validate',input)).data.inputVersion;
  const headers={'X-Input-Version':v,'X-Run-Policy':'reuse'};
  const create=(k:string)=>call('/api/runs',input,{...headers,'Idempotency-Key':k});
  const first=await finished((await create('root')).data.statusUrl);
  const post='/api/runs/'+first.runId+'/supplements';
  const fix={source:'补货台账',sourceUpdatedAt:'2024-11-04T22:15:00Z',fetchedAt:'2024-11-04T23:59:00Z',
    entries:[{metric:'price',observedDate:'2024-11-04',value:415}]};
  const review=await call(post+'/preview',fix,{'X-Input-Version':v});
  assert.equal(review.status,200);
  const child=await call(post,fix,{'X-Input-Version':v,'Idempotency-Key':'sup','X-Revision-Version':review.data.inputVersion});
  assert.equal(child.status,202);
  const next=await create('second');
  assert.notEqual(next.data.runId,first.runId);
  assert.notEqual(next.data.runId,child.data.runId);
  assert.equal((await create('root')).data.runId,first.runId);
  await finished(next.data.statusUrl);
  await finished(child.data.statusUrl);
});
