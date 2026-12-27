import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {ServerResponse} from 'node:http';
import {test} from 'node:test';
import {createRunStore} from '../src/runtime/run-store.ts';
import {createRequestMetrics} from '../src/runtime/http-telemetry.ts';
import {buildDashboard} from '../src/server.ts';
import * as ui from '../web/runtime-ui.js';

function status(){
  const stats=createRequestMetrics();
  function emit(path:string,code:number){
    const res=Object.assign(new EventEmitter(),{statusCode:code}) as unknown as ServerResponse;
    stats.begin(res,'POST',path);
    if(code)res.emit('finish');
    res.emit('close');
  }
  for(let i=0;i<157;i++)emit('/api/runs',202);
  emit('/api/runs',412);emit('/api/datasets/validate',0);emit('/api/assistant/ask',500);
  return {...createRunStore(buildDashboard).operations(),http:stats.snapshot()};
}

test('R222: advise from present pressure, not cumulative errors',()=>{
  const one=status();
  const explain=(row:unknown)=>Object.values(ui.operationsAdvice(row)).join(' ');
  assert.match(explain(one),/有空余/);
  one.capacity.occupied=2;
  assert.match(explain(one),/占满|排队/);
  one.keys.available=0;
  assert.match(explain(one),/回执/);
  one.ingress.active=one.ingress.limit;
  assert.match(explain(one),/接收/);
  one.capacity.draining=1;
  assert.match(explain(one),/退出.*近期任务/);
  one.capacity.draining=0;one.adapters.physical.draining=1;
  assert.match(explain(one),/退出/);
});

test('R223: distinguish newly failed requests and canceled tasks, decline backwards counters',()=>{
  const before=status();
  const after=structuredClone(before);
  after.counts.failed++;
  after.http.counts.failed+=2;after.http.counts.rejected+=3;after.http.counts.disconnected++;
  assert.match(ui.operationsChange(before,after),/失败 1 项.*请求被拒 3 次.*服务异常 2 次.*断开 1 次/);
  assert.doesNotMatch(ui.operationsChange(after,after),/请求被拒|服务异常|断开/);
  after.counts.failed--;
  assert.throws(()=>ui.operationsChange(after,before));
  for(const [part,name] of [['counts','accepted'],['keys','reclaimed'],['adapters','calls'],['integrity','checked'],
    ['direct','completed'],['ingress','accepted'],['receipts','gone'],['sharing','refused']]){
    const b:any=structuredClone(before);b[part][name]++;
    assert.throws(()=>ui.operationsChange(b,before));
    assert.doesNotThrow(()=>ui.operationsChange({...b,startedAt:'2026-01-02T01:02:03Z'},before));
  }
  const prior=structuredClone(before);prior.capacity.queued=1;prior.keys.protected=7;prior.keys.retained=12;
  assert.doesNotThrow(()=>ui.operationsChange(prior,before));
});

test('R224: every request category, status count, sample and issue reconciles',()=>{
  const data=status();
  assert.ok(ui.validOperations(data,true));
  const changes:((h:any)=>void)[]=[
    h=>delete h.operations, h=>h.operations.pop(),h=>h.operations.push(h.operations[0]),
    h=>h.operations[0].counts.responded++,h=>h.operations[1].operation='private-url',
    h=>h.operations[0].latency.samples--,h=>h.operations[1].latency.samples++,
    h=>h.operations[1].latency.p50=0,h=>h.operations[0].latency.p95=-1,h=>h.unit='seconds',
    h=>h.issues.pop(),h=>h.issues[2].id=h.issues[1].id,h=>h.issues[0].path='/surprise',
    h=>h.issues[1].status=200,h=>h.issues[1].reason='busy',h=>h.issues[1].at='not a date',
    h=>h.issues[0].elapsedMs=Infinity,h=>h.issues[0].operation='submit',h=>h.issues[2].status=503,
    h=>h.issues[2].reason='__proto__',h=>h.issues[2].id='invalid-id',h=>h.issues[1].status='408',
  ];
  for(const change of changes){
    const other=structuredClone(data);change(other.http);
    assert.equal(ui.validOperations(other,true),false,change.toString());
  }
});

test('R225: no misleading duration, receipt, admission, or checked-read details',()=>{
  const data=status();
  for(const change of [
    (x:any)=>delete x.latency,(x:any)=>x.latency.unit='us',(x:any)=>x.latency.queue.samples=1,
    (x:any)=>x.latency.run.p95=0,(x:any)=>x.counts.queueTimedOut=1,(x:any)=>x.counts.revisions=1,
    (x:any)=>x.ingress.active=2,(x:any)=>x.ingress.peak=x.ingress.limit+1,(x:any)=>x.ingress.failed++,
    (x:any)=>x.direct.timedOut++,(x:any)=>x.receipts.found=-1,(x:any)=>x.capacity.peak=3,
    (x:any)=>x.keys.reclaimed=-1,(x:any)=>x.integrity.verified++,(x:any)=>x.integrity.reasons.shape++,
    (x:any)=>x.integrity.empty++,(x:any)=>x.integrity.recovered++,(x:any)=>delete x.adapters,
    (x:any)=>x.adapters.unit='ms',(x:any)=>x.adapters.metrics.visitors.duration.samples++,
    (x:any)=>x.adapters.metrics.visitors.rows=-1,(x:any)=>delete x.adapters.metrics.price,
  ]){
    const other=structuredClone(data);change(other);
    assert.equal(ui.validOperations(other,true),false,change.toString());
  }
});
