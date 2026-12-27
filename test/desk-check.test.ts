import test from 'node:test';
import assert from 'node:assert/strict';
import {ledgerSnapshot,probeLedger,makeWatcher,operationSnapshot} from '../scripts/desk-check/probe.js';
import {checkPort,inspect,describe} from '../scripts/desk-check.ts';

function counts(){
  return {limits:{items:500,revisions:200},totals:{items:9,events:17,closed:3},
    session:{since:new Date(0).toISOString(),written:6,replayed:4,batches:1,batchReports:2,duplicates:3,conflicts:0,stale:1,busy:2,errors:3}};
}
const ops=()=>({capacity:{maxRecords:20,retained:4,queued:1,occupied:2,running:1,draining:1,maxConcurrent:2},
  ingress:{active:1,limit:6},direct:{active:0},startedAt:new Date(0).toISOString(),counts:{accepted:9}});
test('F61,71 validate the measured stats contract, including inconsistent integer totals and reaching capacity',()=>{
  const visible=ledgerSnapshot({...counts(),token:'canary'});
  assert.deepEqual(visible,{state:'ok',items:9,max:500,closed:3,open:6,events:17,busy:2,errors:3});
  for(const corrupt of [
    (v:any)=>v.session.since='2026-02-29T00:00:00.000Z',(v:any)=>v.session.written=-1,
    (v:any)=>v.session.duplicates=Infinity,(v:any)=>v.session.replayed=NaN,
    (v:any)=>v.session.batches=2,(v:any)=>v.limits.revisions=201,(v:any)=>v.limits.items='500',
    (v:any)=>v.totals.items=501,(v:any)=>v.totals.events=8,(v:any)=>v.totals.events=1801,
    (v:any)=>v.totals.closed=10,(v:any)=>v.totals.closed=4.4,(v:any)=>delete v.session.errors
  ]){
    const row=counts();corrupt(row);assert.deepEqual(ledgerSnapshot(row),{state:'invalid'});
  }
  const full=counts();full.totals.items=500;full.totals.events=900;
  assert.equal(ledgerSnapshot(full).state,'full');
  for(const value of [null,0,{},false,'123',[]])assert.deepEqual(ledgerSnapshot(value),{state:'invalid'});
});
test('F64,71 operations and port filters do not allow an unknown workload to look idle',()=>{
  assert.equal(checkPort(undefined),4174);
  for(const port of ['1','4175','65535'])assert.equal(checkPort(port),Number(port));
  for(const port of ['', '0','-1','+1','4174?secret','80/path','1.5',' 1','044','0x2','65536','http://127.0.0.1:80'])assert.throws(()=>checkPort(port));
  assert.deepEqual(operationSnapshot(ops()),{state:'ok',retained:4,queued:1,running:1,draining:1,direct:0,receiving:1});
  for(const change of [(o:any)=>o.capacity.retained=1,(o:any)=>o.capacity.occupied=0,(o:any)=>o.direct.active=3,
    (o:any)=>o.capacity.maxConcurrent=0,(o:any)=>o.ingress.active=7,(o:any)=>o.capacity.retained=25,
    (o:any)=>delete o.capacity.draining,(o:any)=>o.startedAt='unknown']){
    const row=ops();change(row);assert.deepEqual(operationSnapshot(row),{state:'invalid'});
  }
});
test('F65 bounded JSON only, fixed paths and no trusted server text on failures',async()=>{
  const resp=(v?:unknown,status=200)=>Response.json(v,{status});
  const sample=await probeLedger(async (path:string,params:RequestInit)=>{
    assert.equal(path,'/api/followup/stats');assert.equal(params.cache,'no-store');
    assert.equal(params.method,'GET');assert.equal(params.redirect,'error');assert.ok(params.signal);
    assert.equal(new Headers(params.headers).get('X-Followup'),'1');
    return resp(counts());
  });
  assert.deepEqual(sample,ledgerSnapshot(counts()));
  for(const [build,state] of [
    [()=>resp({code:'LEDGER_BUSY'},503),'busy'],[()=>resp({code:'STORAGE_UNAVAILABLE'},503),'storage'],
    [()=>resp({code:'STORAGE_UNAVAILABLE'},400),'unavailable'],[()=>resp({},404),'missing'],
    [()=>resp({owner:'canary'},500),'unavailable'],[()=>resp(null),'invalid'],
    [()=>new Response('broken',{headers:{'Content-Type':'application/json'}}),'invalid'],
    [()=>new Response(JSON.stringify(counts()),{headers:{'Content-Type':'text/html'}}),'invalid'],
    [()=>resp({...counts(),secret:'1'.repeat(33_000)}),'invalid'],
    [()=>{throw Error('private path')},'offline']
  ] as const)assert.deepEqual(await probeLedger(build),{state});
  const body=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{'))}});
  const slow=await probeLedger(()=>new Response(body,{headers:{'content-type':'application/json'}}),undefined,25);
  assert.deepEqual(slow,{state:'timeout'});
  assert.equal(body.locked,false);
});
test('F62,66 checks join, cancellation invalidates a late reply, regain and expiry use the right time',async()=>{
  let time=1000;
  const signals:AbortSignal[]=[],loops:ReturnType<typeof Promise.withResolvers<any>>[]=[],out:any[]=[];
  const watcher=makeWatcher((signal:AbortSignal)=>{signals.push(signal);const t=Promise.withResolvers();loops.push(t);return t.promise},
    (result:any,stamp:number)=>out.push([result.state,stamp]),()=>time);
  const a=watcher.run();
  assert.equal(watcher.run(true),a);
  assert.equal(loops.length,1);watcher.pause();assert.ok(signals[0]!.aborted);
  const b=watcher.run();loops[1]!.resolve({state:'storage'});time=2000;await b;
  loops[0]!.resolve({state:'ok'});await a;assert.deepEqual(out,[['storage',2000]]);
  time=31999;await watcher.run();assert.equal(loops.length,2);
  time=32000;const c=watcher.run();loops[2]!.resolve({state:'ok'});await c;assert.equal(loops.length,3);
  time=500;const d=watcher.run();loops[3]!.resolve({state:'busy'});await d;
  assert.deepEqual(out,[['storage',2000],['ok',32000],['busy',500]]);
});
test('F60,64 a healthy diagnosis is not evidence of readable follow-up records',async()=>{
  const seen:string[]=[];
  const result=await inspect(4174,async route=>{
    seen.push(String(route));
    if(route.endsWith('/api/health'))return Response.json({status:'ok',mode:'read-only-diagnosis'});
    if(route.endsWith('/api/operations'))return Response.json({...ops(),owner:'canary'});
    return Response.json({code:'STORAGE_UNAVAILABLE',skuId:'canary'},{status:503});
  });
  assert.equal(result.state,'unavailable');assert.equal(result.ledger.state,'storage');
  assert.deepEqual(seen.sort(),['/api/followup/stats','/api/health','/api/operations'].map(p=>'http://127.0.0.1:4174'+p));
  assert.doesNotMatch(JSON.stringify(result)+describe(result),/canary/);
  assert.match(describe(result),/诊断已连接/);assert.match(describe(result),/暂时无法读取/);
  assert.match(describe(result),/重启.*清空/);
});

test('F124: connection events are optional for prior servers but must agree when reported',()=>{
  const x=counts(),v={...x,session:{...x.session,reopened:3,retriedReads:1,uncertain:2}};
  const output=ledgerSnapshot(v);
  assert.equal(output.reopened,3);assert.equal(output.uncertain,2);assert.equal(output.retriedReads,1);
  for(const bad of [{reopened:0},{uncertain:4},{retriedReads:null},{uncertain:-1},{reopened:1.2},{retriedReads:undefined}])
    assert.deepEqual(ledgerSnapshot({...v,session:{...v.session,...bad}}),{state:'invalid'});
});
