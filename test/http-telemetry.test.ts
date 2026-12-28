import assert from 'node:assert/strict';
import {test} from 'node:test';
import {EventEmitter} from 'node:events';
import type {ServerResponse} from 'node:http';
import {createRequestMetrics,requestId,recordIssue} from '../src/runtime/http-telemetry.ts';

const response=(statusCode:number)=>Object.assign(new EventEmitter(),{statusCode}) as unknown as ServerResponse;
const flush=(r:ServerResponse)=>{r.emit('finish');r.emit('close');};

test('R40-R41: count one terminal event, no caller labels, no cross-instance state, latency ignores interrupted responses',()=>{
  const first=createRequestMetrics(),second=createRequestMetrics();
  for(const url of ['/','/index.html','/api/health','/api/operations?anything=1','/operations','/api/operations']){
    const r=response(404);first.begin(r,'GET',url);flush(r);
  }
  assert.equal(first.snapshot().counts.total,0);
  const ok=response(202),stale=response(412),closed=response(200),bad=response(500);
  for(const r of [ok,stale,closed,bad]){
    first.begin(r,'POST','/api/runs?private=secret-test');
    assert.match(requestId(r),/^[a-f0-9-]{36}$/);
  }
  recordIssue(stale,'INPUT_CHANGED');
  recordIssue(bad,'secret-test');
  assert.equal(first.snapshot().counts.active,4);
  assert.deepEqual(second.snapshot().counts, {total:0,active:0,responded:0,rejected:0,failed:0,disconnected:0});
  flush(ok);flush(stale);
  closed.emit('close');flush(closed);flush(bad);
  const a=first.snapshot();
  assert.deepEqual(a.counts,{total:4,active:0,responded:1,rejected:1,failed:1,disconnected:1});
  assert.equal(a.operations.length,1);
  assert.equal(a.operations[0].operation,'submit');
  assert.equal(a.operations[0].latency.samples,3);
  assert.deepEqual(a.issues.map(item=>[item.id,item.status,item.reason]),[
    [requestId(bad),500,'internal'],[requestId(closed),null,'interrupted'],[requestId(stale),412,'version']]);
  assert.doesNotMatch(JSON.stringify(a),/secret-test|private|INPUT_CHANGED/);
  assert.equal(second.snapshot().issues.length,0);
  a.counts.active=44;
  a.issues[0].status=418;
  assert.equal(first.snapshot().counts.active,0);
  assert.equal(first.snapshot().issues[0].status,500);
});

test('R41-R42: bounded, per-operation response samples, fixed event dictionaries and independent error retention',()=>{
  const stats=createRequestMetrics();
  const ids:string[]=[];
  for(let i=0;i<320;i++){
    const r=response(i<280?404:200);
    stats.begin(r,'UNEXPECTED_METHOD','/api/invented-route-'+i+'/person');
    recordIssue(r,'sensitive-value-'+i);
    if(i<280)ids.unshift(requestId(r));
    flush(r);
    assert.equal(r.listenerCount('finish')+r.listenerCount('close'),0);
  }
  const upload=response(400);
  stats.begin(upload,'POST','/api/datasets/validate');flush(upload);
  const a=stats.snapshot();
  assert.equal(a.window,128);
  assert.equal(a.issueLimit,12);
  assert.equal(a.counts.total,321);
  assert.equal(a.counts.rejected,281);
  assert.equal(a.operations.length,2);
  assert.equal(a.operations.find(v=>v.operation==='other')?.latency.samples,128);
  assert.equal(a.operations.find(v=>v.operation==='validate')?.latency.samples,1);
  assert.deepEqual(a.issues.map(item=>item.id),[requestId(upload),...ids.slice(0,11)]);
  assert.equal(a.issues[0].reason,'input');
  for(const item of a.issues){
    assert.deepEqual(Object.keys(item).sort(),['at','elapsedMs','id','operation','reason','status']);
    assert.ok(Number.isFinite(Date.parse(item.at))&&item.elapsedMs>=0);
  }
  for(const row of a.operations)assert.ok(row.latency.p50! <= row.latency.p95!);
  assert.doesNotMatch(JSON.stringify(a),/invented-route|person|UNEXPECTED_METHOD|sensitive-value/);
});

test('R41: every production category addressed by the UI has exactly one stable tag',()=>{
  const stats=createRequestMetrics();
  const job='/api/runs/run-00000000-0000-0000-0000-000000000000';
  const cases=[
    ['POST','/api/runs','submit'],['GET','/api/runs','progress'],['GET',job,'progress'],
    ['GET',job+'/brief','export'],['GET',job+'/report','export'],
    ['POST',job+'/supplements/preview','preview'],['POST',job+'/supplements','revise'],
    ['POST',job+'/cancel','cancel'],['POST','/api/datasets/validate','validate'],
    ['GET','/api/datasets/uci/23203','dataset'],['POST','/api/assistant/messages','assistant'],
    ['POST','/api/diagnose-dataset','diagnose'],['GET','/api/dashboard','diagnose'],
    ['GET','/api/evaluations/sensitivity','evaluation'],
  ];
  for(const [method,path,tag] of cases){
    const r=response(403);
    stats.begin(r,method,path);flush(r);
    assert.equal(stats.snapshot().issues[0]?.operation,tag);
    assert.equal(stats.snapshot().issues[0]?.reason,'access');
  }
  assert.equal(stats.snapshot().counts.total,cases.length);
});
