import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {start} from './operator-service.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

const path='/api/runs/receipt';
const auth={'idempotency-key':'sample-request-marker'};

test('R45-R46: 12 concurrent lookups do not restart, replay, prolong or reveal a diagnostic input',async t=>{
  const {call,example,finished,submit}=await start(t,{maxRecords:1,keyRetentionMs:2000});
  const version=(await call('/api/datasets/validate',example)).data.inputVersion;
  const body={intentVersion:version};
  const lookup=()=>call(path,body,auth);
  assert.equal((await call(path)).status,405);
  assert.equal((await call(path,{},auth)).status,400);
  assert.equal((await call(path,body)).status,428);
  assert.equal((await call(path,{...body,storeId:'private'},auth)).status,400);
  assert.equal((await call(path,body,{...auth,origin:'https://other.test'})).status,403);
  assert.equal((await call(path+'?key=other',body,auth)).status,400);
  assert.equal((await lookup()).status,404);
  const job=(await submit(auth['idempotency-key'])).data;
  await finished(job.statusUrl);
  const before=(await call('/api/operations')).data;
  const many=await Promise.all(Array.from({length:12},lookup));
  for(const task of many){
    assert.equal(task.status,200);
    assert.deepEqual(task.data,{intentVersion:version,inputVersion:version,runId:job.runId,kind:'diagnosis',status:'completed'});
    assert.doesNotMatch(JSON.stringify(task.data),/sample-request-marker|provenance|storeId|skuId/);
  }
  const changed=await call(path,{intentVersion:'0'.repeat(64)},auth);
  assert.equal(changed.status,409);
  assert.doesNotMatch(JSON.stringify(changed.data),/run-|storeId|inputVersion|skuId/);
  const after=(await call('/api/operations')).data;
  for(const name of ['counts','adapters','direct','capacity'])assert.deepEqual(after[name],before[name]);
  assert.deepEqual(after.receipts,{found:12,unknown:1,gone:0,conflicts:1});
  assert.doesNotMatch(JSON.stringify(after),/sample-request-marker|run-[0-9a-f-]+|p-6e73ee6e/);
  await finished((await submit('next')).data.statusUrl);
  assert.equal((await lookup()).status,410);
  assert.equal((await submit(auth['idempotency-key'])).status,410);
  assert.equal((await call('/api/operations')).data.receipts.gone,1);
  const second=await start(t);
  assert.equal((await second.call(path,body,auth)).status,404);
});

test('R46: failed or cancelled work reconciles without retry and lookups never keep expired tombstones alive',async t=>{
  const release=Promise.withResolvers<void>();
  let n=0;
  t.after(()=>release.resolve());
  const {call,submit,finished}=await start(t,{maxRecords:1,keyRetentionMs:50,
    diagnose:async(...args)=>{
      n++;
      if(n===1)await release.promise;
      if(n===2)throw Error('private');
      return diagnoseWithTools(...args);
    }});
  const first=(await submit('job1')).data;
  const lookup=(key:string)=>call(path,{intentVersion:first.inputVersion},{'idempotency-key':key});
  assert.equal((await lookup('job1')).data.status,'running');
  await call(first.statusUrl+'/cancel',{});
  release.resolve();
  assert.equal((await lookup('job1')).data.status,'cancelled');
  const second=await finished((await submit('job2')).data.statusUrl);
  assert.equal(second.status,'failed');
  assert.equal((await lookup('job2')).data.status,'failed');
  await wait(90);
  assert.equal((await lookup('job1')).status,404);
  assert.equal((await lookup('job2')).data.status,'failed');
  const replacement=await submit('job1');
  assert.equal(replacement.status,202);
  assert.notEqual(replacement.data.runId,first.runId);
  await finished(replacement.data.statusUrl);
  assert.equal(n,3);
});

test('R45: a supplement is found by its intent, never by the resulting version, even after parent eviction',async t=>{
  const {call,submit,finished}=await start(t,{maxRecords:1});
  const input=(await call('/api/datasets/examples/gap')).data;
  const parent=await finished((await submit('base',input)).data.statusUrl);
  const api='/api/runs/'+parent.runId+'/supplements';
  const data=parent.supplementPlan.demo;
  const headers={'x-input-version':parent.inputVersion};
  const preview=(await call(api+'/preview',data,headers)).data;
  const child=(await call(api,data,{...headers,...auth,'x-revision-version':preview.inputVersion})).data;
  await finished(child.statusUrl);
  assert.equal((await call('/api/runs/'+parent.runId)).status,404);
  const same=await call(path,{intentVersion:preview.intentVersion},auth);
  assert.deepEqual(same.data,{inputVersion:child.inputVersion,intentVersion:preview.intentVersion,
    runId:child.runId,kind:'supplement',status:'completed'});
  assert.equal((await call(path,{intentVersion:child.inputVersion},auth)).status,409);
  const ops=(await call('/api/operations')).data;
  assert.equal(ops.counts.revisions,1);
  assert.equal(ops.counts.replayed,0);
  assert.equal(ops.receipts.found,1);
});
