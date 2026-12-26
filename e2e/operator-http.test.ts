import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { createAppServer, type RunStoreOptions } from '../src/server.ts';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { createJsonReadOnlyTools } from '../src/data/json-tools.ts';
import { beforeRead } from './monitor-reads.ts';

async function start(t:TestContext, options:RunStoreOptions={}) {
  const server = createAppServer(options);
  server.listen(0, '127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:'+address.port;
  async function call(path:string, data?:unknown, headers:Record<string,string>={}) {
    const r=await fetch(base+path,{ method:data===undefined?'GET':'POST',
      headers:{'content-type':'application/json',...headers},
      body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(7000)});
    return { status:r.status,headers:r.headers,data:await r.json() };
  }
  const example=(await call('/api/datasets/samples/02')).data;
  const submit=(key?:string,d=example,version?:string)=>call('/api/runs',d,{
    ...(key===undefined?{}:{'Idempotency-Key':key}),...(version?{'X-Input-Version':version}:{})});
  async function finished(path:string) {
    for(let i=0;i<400;i++){
      const r=await call(path);assert.equal(r.status,200);
      if(!['queued','running'].includes(r.data.status))return r.data;
      await wait(5);
    }
    throw Error('test task remained active');
  }
  return {base,call,example,submit,finished};
}

test('M3: HTTP uses a trusted path from the same version without changing the business diagnosis',async t=>{
  const {example,submit,finished}=await start(t);
  const run=await submit('snapshot-1',{...example,routing:{version:'injected',routes:[],budget:0}});
  const result=await finished(run.data.statusUrl);
  const direct=await diagnoseWithTools(example.diagnosisCase,createJsonReadOnlyTools(example));
  assert.equal(result.status,'completed');
  const report=result.report;
  assert.deepEqual(report.ranking,direct.ranking);
  assert.deepEqual(report.verification,JSON.parse(JSON.stringify(direct.verification)));
  assert.deepEqual(report.observations,direct.observations);
  const paths=report.trace.filter((e:any)=>e.route);
  assert.equal(paths.length,report.queriedMetrics.length);
  assert.ok(paths.every((e:any)=>e.route.kind==='index'&&!e.route.fallback));
});

test('R1/R3: concurrent same-key retries occupy one slot, even when full',async t=>{
  let executions=0;
  const gate=Promise.withResolvers<void>();
  t.after(()=>gate.resolve());
  const {submit,example,call,finished}=await start(t,{maxRecords:1,maxConcurrent:1,
    diagnose:async (...args)=>{ executions++; await gate.promise;return diagnoseWithTools(...args); }});
  const list=await Promise.all(Array.from({length:16},()=>submit('batch-single')));
  const accepted=list.find(item=>item.data.replayed===false)?.data;
  assert.equal(list.filter(r=>r.status===202).length,16);
  assert.equal(new Set(list.map(r=>r.data.runId)).size,1);
  assert.equal(list.filter(r=>r.data.replayed).length,15);
  assert.equal(executions,1);
  assert.equal(new Set(list.map(r=>r.headers.get('x-request-id'))).size,16);
  assert.ok(list.every(r=>r.headers.get('location')===accepted.statusUrl));
  assert.equal((await submit('batch-single',{...example,synthetic:false})).status,409);
  const full=await submit('second');
  assert.equal(full.status,429);assert.equal(full.headers.get('retry-after'),'1');
  const status=await call(accepted.statusUrl);
  assert.equal(status.data.status,'running');
  gate.resolve();
  const final=await finished(accepted.statusUrl);
  assert.equal(final.status,'completed');
  const again=await submit('batch-single');
  assert.equal(again.data.status,'completed');
  assert.equal(again.data.runId,accepted.runId);
  assert.equal(again.data.report,undefined);
  const second=await submit('second');
  assert.equal(second.status,202);
  assert.equal((await submit('batch-single')).status,410);
  assert.equal((await call(accepted.statusUrl)).status,404);
  assert.equal((await call(second.data.statusUrl)).status,200);
});

test('R2: preflight version locks one JSON snapshot, independent of object key order',async t=>{
  const {call,example,submit,finished}=await start(t);
  const body=Object.fromEntries(Object.entries(example).reverse());
  const preflight=(await call('/api/datasets/validate',example)).data;
  assert.match(preflight.inputVersion,/^[a-f0-9]{64}$/);
  assert.equal((await call('/api/datasets/validate',body)).data.inputVersion,preflight.inputVersion);
  const changed={...example,observations:[...example.observations].reverse()};
  assert.equal((await submit('request',changed,preflight.inputVersion)).status,412);
  assert.equal((await submit('bad key')).status,400);
  assert.equal((await submit('x'.repeat(129))).status,400);
  assert.equal((await submit('duplicate,another')).status,400);
  assert.equal((await call('/api/runs')).data.count,0);
  const r=await submit('request',body,preflight.inputVersion);
  const task=await finished(r.data.statusUrl);
  assert.equal(task.inputVersion,preflight.inputVersion);
  assert.equal(task.report.inputVersion,task.inputVersion);
  assert.equal(task.report.runId,task.runId);
  assert.deepEqual((await call(r.data.statusUrl+'/report')).data,task.report);
  assert.equal((await submit('request',example)).data.runId,task.runId);
  assert.equal((await submit('request',changed)).status,409);
  assert.notEqual((await submit()).data.runId,(await submit()).data.runId);
});

test('R4: cancellation is idempotent, tombstones survive eviction and late success cannot publish',async t=>{
  const gate=Promise.withResolvers<void>();t.after(()=>gate.resolve());
  let seen:AbortSignal|undefined,started=0;
  const {call,submit,finished}=await start(t,{maxRecords:3,maxConcurrent:1,diagnose:async(c,tools,o)=>{
    started++;seen=o?.signal;await gate.promise;
    // This runner deliberately ignores cancellation, but it still retains
    // the submitted provenance, trace observer and budget configuration.
    return diagnoseWithTools(c,tools,{...o,signal:undefined});
  }});
  const [a,b,c]=[await submit('a'),await submit('b'),await submit('c')].map(r=>r.data);
  assert.equal((await call(c.statusUrl)).data.queuePosition,2);
  const cancel=(x:any)=>call(x.statusUrl+'/cancel',{});
  assert.equal((await call(a.statusUrl+'/cancel',{}, {origin:'https://foreign.invalid'})).status,403);
  assert.equal((await cancel(b)).data.status,'cancelled');
  assert.equal((await cancel(a)).data.status,'cancelled');
  assert.equal(seen?.aborted,true);
  assert.equal((await cancel(a)).data.status,'cancelled');
  assert.equal((await submit('a')).data.status,'cancelled');
  assert.equal((await call(c.statusUrl)).data.queuePosition,1);
  const op=(await call('/api/operations')).data;
  assert.equal(op.capacity.occupied,1);
  assert.equal(op.counts.cancelled,2);
  assert.equal(started,1);
  gate.resolve();
  assert.equal((await finished(c.statusUrl)).status,'completed');
  assert.equal((await cancel(c)).status,409);
  assert.equal(started,2);
  for(const task of [a,b]){
    assert.equal((await call(task.statusUrl)).data.status,'cancelled');
    assert.equal((await call(task.statusUrl+'/report')).status,409);
    assert.equal((await call('/api/assistant/messages',{message:'解释',runId:task.runId})).status,409);
  }
});

test('R4/R5: deadline aborts in-flight queries and progress is observable without exposing identifiers',async t=>{
  const blocked=Promise.withResolvers<void>();t.after(()=>blocked.resolve());
  let aborted=0;
  const {call,submit,finished,example}=await start(t,{runTimeoutMs:120,diagnose:(c,tools,o)=>
    diagnoseWithTools(c,beforeRead(tools,async (_m,signal)=>{
      signal!.addEventListener('abort',()=>{aborted++;blocked.resolve();},{once:true});
      await blocked.promise;
    }),o)});
  const req=(await submit('do-not-echo-123')).data;
  const current=(await call(req.statusUrl)).data;
  assert.equal(current.progress.phase,'reading');
  const final=await finished(req.statusUrl);
  assert.equal(final.status,'failed');
  assert.equal(final.failureCode,'deadline');
  assert.equal(aborted,2);
  assert.equal(final.report,undefined);
  assert.equal((await submit('do-not-echo-123')).data.status,'failed');
  const ops=(await call('/api/operations')).data;
  assert.equal(ops.counts.failed,1);assert.equal(ops.counts.timedOut,1);
  assert.equal(ops.counts.replayed,1);
  assert.ok(ops.latency.run.p95>=0);
  for (const s of ['do-not-echo-123',req.runId,example.diagnosisCase.storeId,example.diagnosisCase.skuId])
    assert.ok(!JSON.stringify(ops).includes(s));
});

test('R6: runner cannot publish a wrong-scope report or leak input identifiers through failure',async t=>{
  const {call,submit,finished}=await start(t,{diagnose:async(...args)=>{
    const report=await diagnoseWithTools(...args);
    report.diagnosisCase={...report.diagnosisCase,skuId:'other-store-sensitive'};
    return report;
  }});
  const r=(await submit('inconsistent')).data;
  const final=await finished(r.statusUrl);
  assert.equal(final.status,'failed');assert.equal(final.failureCode,'inconsistent');
  assert.equal(final.dashboard,undefined);assert.equal((await call(r.statusUrl+'/report')).status,409);
  assert.ok(!JSON.stringify(final).includes('other-store-sensitive'));
});

test('preflight gives concrete coverage reasons without publishing metrics or treating a blank file as clean',async t=>{
  const {call,example}=await start(t);
  const data=structuredClone(example);
  data.observations=data.observations.filter((r:any)=>r.metric==='units_sold');
  const limited=await call('/api/datasets/validate',data);
  assert.equal(limited.data.valid,true);
  assert.equal(limited.data.readiness.level,'limited');
  assert.ok(limited.data.readiness.issues.some((x:any)=>x.metric==='visitors'));
  data.observations=[];
  const missing=await call('/api/datasets/validate',data);
  assert.equal(missing.data.readiness.level,'incomparable');
  assert.equal(missing.data.readiness.issues[0].metric,'units_sold');
  const sample=structuredClone(example);
  const one=sample.observations.find((x:any)=>x.metric==='units_sold');
  const conflict=await call('/api/datasets/validate',{...sample,observations:[...sample.observations,
    {...one,source:'PRIVATE SOURCE',observationId:'PRIVATE ID',value:12345678}]});
  assert.equal(conflict.data.readiness.level,'incomparable');
  assert.ok(conflict.data.readiness.issues.some((x:any)=>x.code==='conflict'&&x.metric==='units_sold'));
  assert.doesNotMatch(JSON.stringify(conflict.data),/PRIVATE|12345678/);
});

test('normal, competing and poorly dated signals carry a single operator outcome through upload, history, report, dashboard and chat',async t=>{
  const {call,submit,finished}=await start(t);
  for(const [name,key] of [['steady','normal'],['joint','joint'],['timing','investigate'],['gap','uncertain']]){
    const res=await call('/api/datasets/examples/'+name);
    assert.equal(res.status,200);
    assert.deepEqual(Object.keys(res.data).sort(),['diagnosisCase','observations','provenance','synthetic']);
    assert.equal(res.data.synthetic,true);
    const accepted=await submit('demo-'+name,res.data);
    const result=await finished(accepted.data.statusUrl);
    const history=(await call('/api/runs')).data.runs.find((r:any)=>r.runId===result.runId);
    const report=(await call(accepted.data.statusUrl+'/report')).data;
    const sync=(await call('/api/diagnose-dataset',res.data)).data;
    assert.equal(result.outcome,key);
    assert.equal(history.outcome,key);
    assert.equal(report.outcome,key);
    assert.equal(result.dashboard.run.outcome,key);
    assert.equal(sync.dashboard.run.outcome,key);
    assert.equal(sync.report.outcome,key);
    assert.deepEqual(result.report,report);
    assert.deepEqual(sync.report.verification,report.verification);
    assert.equal(history.observations,undefined);
    const chat=(await call('/api/assistant/messages',{runId:result.runId,message:'为什么？'})).data;
    assert.match(chat.answer,key==='joint'?/同期/:key==='normal'?/未达到/:key==='investigate'?/调价/:/不能确定|未通过/);
  }
  assert.equal((await call('/api/datasets/examples/timing?labels=1')).status,400);
  assert.ok((await call('/api/datasets/examples/confirmation')).status>=400);
});

test('business brief is immutable, comes only from completed snapshots and never contains raw rows',async t=>{
  const hold=Promise.withResolvers<void>();t.after(()=>hold.resolve());
  const {base,call,submit,finished,example}=await start(t,{maxRecords:1,diagnose:async (...args)=>{
    await hold.promise; return diagnoseWithTools(...args);
  }});
  const input=structuredClone(example);
  const unsafe='<b>SHOP-06</b> & Co.';
  input.diagnosisCase.storeId=unsafe;
  input.provenance='PRIVATE_EXPORT_REFERENCE';
  for(const row of input.observations)row.storeId=unsafe;
  const received=await submit('must-not-appear',input);
  const path=received.data.statusUrl;
  assert.equal((await call(path+'/brief')).status,409);
  hold.resolve();
  const data=await finished(path);
  assert.equal(data.status,'completed');
  const server=(await call(path)).data;
  assert.ok(server.report);
  assert.equal((await call(path+'/brief?sku=override')).status,400);
  assert.equal((await call(path+'/brief',{})).status,405);
  const res=await fetch(base+path+'/brief');
  assert.equal(res.status,200);
  assert.match(res.headers.get('content-type')!,/text\/html/);
  assert.match(res.headers.get('content-disposition')!,/^attachment; filename="diagnosis-brief-run-[\da-f-]+\.html"$/);
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.match(res.headers.get('content-security-policy')!,/default-src 'none'/);
  const html=await res.text();
  assert.equal(html,await (await fetch(base+path+'/brief')).text());
  assert.ok(html.includes(data.runId)&&html.includes(data.inputVersion.slice(0,12)));
  assert.ok(html.includes(data.report.verification.reason));
  assert.ok(html.includes('&lt;b&gt;SHOP-06&lt;/b&gt; &amp; Co.'));
  assert.doesNotMatch(html,/PRIVATE_EXPORT_REFERENCE|must-not-appear|<script|<b>SHOP-06|<form|https?:|sourceUpdatedAt/i);
  assert.ok(!html.includes(data.report.observations[0].observationId));
  const again=await submit('second',input);
  assert.equal(again.status,202);
  assert.equal((await call(path+'/brief')).status,404);
});

test('R8: synchronous imports and built-in report endpoints cannot bypass the job limit',async t=>{
  const release=Promise.withResolvers<void>(),entered=Promise.withResolvers<void>();
  let calls=0;
  const {call,submit,example,finished}=await start(t,{
    maxConcurrent:1,diagnose:async(...args)=>{
      if(++calls===1){entered.resolve();await release.promise;}
      return diagnoseWithTools(...args);
    }
  });
  try{
    const task=(await submit('occupy')).data;
    await entered.promise;
    const responses=await Promise.all([call('/api/diagnose-dataset',example),call('/api/dashboard'),call('/api/diagnose')]);
    assert.deepEqual(responses.map(x=>x.status),[429,429,429]);
    assert.ok(responses.every(x=>x.headers.get('retry-after')==='1'));
    assert.equal((await call('/api/health')).status,200);
    assert.equal((await submit('occupy')).data.replayed,true);
    release.resolve();
    assert.equal((await finished(task.statusUrl)).status,'completed');
    const r=await call('/api/diagnose-dataset',example,{'X-Input-Version':task.inputVersion});
    assert.equal(r.status,200);
    assert.equal(r.data.inputVersion,task.inputVersion);
    assert.equal((await call('/api/diagnose-dataset',example,{'X-Input-Version':'old'})).status,412);
    assert.equal((await call('/api/diagnose-dataset',example,{'Idempotency-Key':'unsupported'})).status,400);
    assert.equal(calls,2);
    assert.equal((await call('/api/runs')).data.count,1);
    const ops=(await call('/api/operations')).data;
    assert.equal(ops.direct.rejected,3);
    assert.equal(ops.direct.completed,1);
    assert.equal(ops.capacity.peak,1);
    assert.equal(ops.capacity.occupied,0);
  }finally{release.resolve();}
});

test('R8/R9: a late synchronous runner keeps its slot until it actually exits, then queued work is admitted',async t=>{
  const release=Promise.withResolvers<void>();
  let oldSignal:AbortSignal|undefined;
  let calls=0;
  const {call,example,submit,finished}=await start(t,{maxConcurrent:1,runTimeoutMs:380,queueTimeoutMs:5000,
    diagnose:async (c,tools,options)=>{
      if(++calls===1){
        oldSignal=options?.signal;
        await release.promise;
      }
      return diagnoseWithTools(c,tools,options);
    }});
  try{
    const response=await call('/api/diagnose-dataset',example);
    assert.equal(response.status,504);
    assert.ok(oldSignal?.aborted);
    assert.equal(response.data.report,undefined);
    const task=(await submit('waiter')).data;
    const during=(await call('/api/operations')).data;
    assert.equal(during.capacity.queued,1);
    assert.equal(during.capacity.draining,1);
    assert.equal(during.direct.timedOut,1);
    assert.equal(during.direct.active,0);
    assert.equal(during.capacity.occupied,1);
    assert.equal((await call('/api/dashboard')).status,429);
    release.resolve();
    assert.equal((await finished(task.statusUrl)).status,'completed');
    assert.equal(calls,2);
    const after=(await call('/api/operations')).data;
    assert.equal(after.capacity.occupied,0);
    assert.equal(after.capacity.draining,0);
    assert.equal(after.direct.failed,1);
    assert.equal(after.direct.completed,0);
  }finally{release.resolve();}
});

test('R9: client disconnect cancels a one-shot request, while queued submissions survive disconnect',async t=>{
  const started=Promise.withResolvers<void>();
  const stopped=Promise.withResolvers<void>();
  const {base,call,example}=await start(t,{runTimeoutMs:5000,maxConcurrent:1,diagnose:async(c,tools,o)=>{
    started.resolve();
    await new Promise<void>(resolve=>o!.signal!.addEventListener('abort',()=>{stopped.resolve();resolve()},{once:true}));
    return diagnoseWithTools(c,tools,o);
  }});
  const controller=new AbortController();
  const pending=fetch(base+'/api/diagnose-dataset',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(example),signal:controller.signal});
  await Promise.race([started.promise,wait(1000,undefined,{ref:false})]);
  controller.abort();
  await assert.rejects(pending);
  assert.ok(await Promise.race([stopped.promise.then(()=>true),wait(1500,false,{ref:false})]));
  const ops=(await call('/api/operations')).data;
  assert.equal(ops.direct.disconnected,1);
  assert.equal(ops.capacity.occupied,0);
  assert.equal(ops.counts.accepted,0);
});

test('R10: imported synchronous report undergoes the same snapshot and evidence checks',async t=>{
  const {call,example}=await start(t,{diagnose:async(...args)=>{
    const report=await diagnoseWithTools(...args);
    report.context.items[0].text='misbound-confidential-content';
    return report;
  }});
  const r=await call('/api/diagnose-dataset',example);
  assert.equal(r.status,500);
  assert.equal(r.data.code,'INCONSISTENT_REPORT');
  assert.doesNotMatch(JSON.stringify(r.data),/misbound|confidential/);
  assert.equal((await call('/api/runs')).data.count,0);
});

test('R12: a stalled upload has bounded capacity and cannot block health, cancellation polling or a later valid upload',async t=>{
  const {base,call,example}=await start(t,{maxBodyReads:1});
  const {request}=await import('node:http');
  const partial=request(base+'/api/runs',{method:'POST',headers:{'Content-Type':'application/json'}});
  partial.on('error',()=>{});
  partial.write('{"observations":');
  try{
    for(let i=0;i<30;i++){
      if((await call('/api/operations')).data.ingress?.active===1)break;
      await wait(10);
    }
    const refused=await call('/api/datasets/validate',example);
    assert.equal(refused.status,429);
    assert.equal(refused.data.code,'UPLOAD_CAPACITY');
    assert.equal((await call('/api/health')).status,200);
    assert.equal((await call('/api/runs')).data.count,0);
  }finally{partial.destroy();}
  for(let i=0;i<30;i++){
    if((await call('/api/operations')).data.ingress.active===0)break;
    await wait(10);
  }
  const invalid=Buffer.concat([Buffer.from('{"message":"'),Buffer.from([0x80]),Buffer.from('"}')]);
  const bad=await fetch(base+'/api/assistant/messages',{method:'POST',headers:{'content-type':'application/json'},body:invalid});
  assert.equal(bad.status,400);
  assert.equal((await call('/api/datasets/validate',example)).status,200);
  const ops=(await call('/api/operations')).data;
  assert.equal(ops.ingress.active,0);
  assert.equal(ops.ingress.peak,1);
  assert.equal(ops.ingress.rejected,1);
  assert.equal(ops.ingress.failed,2);
  assert.equal(ops.ingress.accepted,3);
});

test('R11: adapter timing and fixed metric counts reflect an idempotent run and a distinct synchronous invocation',async t=>{
  const {call,example,submit,finished}=await start(t);
  const receipt=(await submit('secret-key')).data;
  const record=await finished(receipt.statusUrl);
  await submit('secret-key');
  const once=(await call('/api/operations')).data;
  assert.ok(once.adapters);
  assert.equal(once.adapters.calls,record.report.queriedMetrics.length);
  assert.equal(once.adapters.calls,once.adapters.routes.index);
  assert.equal(once.adapters.active,0);
  const rows=record.report.observations.filter((r:any)=>r.metric==='visitors');
  assert.equal(once.adapters.metrics.visitors.rows,rows.length);
  assert.equal((await call('/api/diagnose-dataset',example)).status,200);
  const next=(await call('/api/operations')).data;
  assert.equal(next.adapters.calls,once.adapters.calls*2);
  assert.equal(next.counts.reads,once.counts.reads);
  assert.equal(next.direct.completed,1);
  for(const key of [receipt.runId,'secret-key',receipt.storeId,receipt.skuId,receipt.inputVersion,
    rows[0].source,rows[0].observationId]){
    assert.ok(!JSON.stringify(next).includes(key),key);
  }
});
