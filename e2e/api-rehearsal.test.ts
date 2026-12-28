import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {rehearse} from '../examples/diagnosis-flow.ts';

test('R295–298: simultaneous local examples use their own stores, exact receipts and two real reports',async()=>{
  const [left,right]=await Promise.all([
    rehearse(),
    promisify(execFile)(process.execPath,['examples/diagnosis-flow.ts','--json'],{timeout:25000})
      .then(({stdout,stderr})=>{assert.equal(stderr,'');return JSON.parse(stdout)}),
  ]);
  for(const value of [left,right]){
    assert.equal(value.synthetic,true);
    assert.equal(value.before,'uncertain');
    assert.equal(value.after,'investigate');
    assert.equal(value.firstCause,'conversion_decline');
    assert.equal(value.gap,'2024-11-04/price');
    assert.equal(value.accepted,2);
    assert.equal(value.completed,2);
    assert.equal(value.replayed,2);
    assert.equal(value.receipts,2);
    assert.equal(value.preconditionFailed,1);
    assert.equal(value.revisions,1);
    assert.equal(value.originalUnchanged,true);
    assert.equal(value.drained,true);
    assert.ok(value.reads>0&&value.references>0);
    assert.equal(value.adapterCalls,value.reads);
    assert.equal(value.calls.filter((c:{status:number})=>c.status===412).length,1);
    assert.equal(value.calls.filter((c:{status:number})=>c.status===202).length,4);
    assert.equal(new Set(value.calls.map((c:{id:string})=>c.id)).size,value.calls.length);
    assert.doesNotMatch(JSON.stringify(value),/Idempotency|observations|sourceUpdatedAt|skuId|storeId|diagnosisCase|[a-f\d]{64}/);
  }
  for(const c of left.calls)assert.ok(!right.calls.some((d:{id:string})=>d.id===c.id));
});

test('R299: an interrupted request stops the demonstration and closes its own server',async()=>{
  let origin='',calls=0;
  await assert.rejects(rehearse(async(url,init)=>{
    calls++;
    origin=new URL(String(url)).origin;
    if(calls===2)throw Error('No response');
    return fetch(url,init);
  }),/预检/);
  assert.equal(calls,2);
  assert.ok(origin.startsWith('http://127.0.0.1:'));
  await assert.rejects(fetch(origin+'/api/health',{signal:AbortSignal.timeout(1200)}));
});

test('R298: an unexpected physical read on a retry fails the audit',async()=>{
  await assert.rejects(rehearse(async(url,init)=>{
    const r=await fetch(url,init);
    if(!String(url).endsWith('/api/operations'))return r;
    const result=await r.json();
    result.adapters.calls++;
    return Response.json(result,{headers:r.headers});
  }),/读取/);
});

test('R299: failure to confirm a version conflict cannot pass the demonstration',async()=>{
  let rejected=false;
  await assert.rejects(rehearse(async(url,init)=>{
    const r=await fetch(url,init);
    if(r.status!==412)return r;
    rejected=true;
    return new Response(await r.text(),{status:202,headers:r.headers});
  }),/版本/);
  assert.equal(rejected,true);
});
