import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import * as intake from '../web/intake.js';
import * as csv from '../web/daily-csv.js';
import * as receipts from '../web/receipts.js';
import * as runtime from '../web/runtime-ui.js';
import {createRunStore} from '../src/runtime/run-store.ts';
import {buildDashboard} from '../src/server.ts';
import {acceptBusinessInput,buildDatasetValidationSummary} from '../src/runtime/intake.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {storeWeek} from '../scripts/rounds/simulate.ts';
import {scanStore} from '../scripts/rounds/screen.js';
import {inspectReport} from '../scripts/direction/artifact.js';
import {reviewDirection} from '../scripts/direction/signal.js';
import {prepareRound} from '../scripts/rounds/intake.js';
import {createRoundQueue,roundRequest} from '../scripts/rounds/queue.js';

type OnCall=(path:string,opts:any,standard:()=>any)=>any;
let id=0;
async function setup(t:TestContext,count=3,trap:OnCall=(_a,_b,get)=>get()){
  const store=createRunStore(buildDashboard);
  t.after(()=>store.shutdown(300));
  const text=storeWeek('development',id++).mix.text,scan=scanStore(text,csv);
  const selected=scan.candidates.slice(0,count).map(r=>r.skuId);
  const source={source:'巡检表',declared:'true',updated:'2025-09-08T12:00',fetched:'2025-09-08T13:00',partial:false};
  const logs:{path:string;key:string;version:string}[]=[];
  const request=async(path:string,opts:any={},_timeout?:number,note?:(v:string)=>void)=>{
    const h=new Headers(opts.headers),key=h.get('Idempotency-Key')!,version=h.get('X-Input-Version')!;
    note?.(randomUUID());
    const data=opts.body?JSON.parse(opts.body):undefined;
    if(path==='/api/datasets/validate'){
      const input=acceptBusinessInput(data);
      return {...buildDatasetValidationSummary(input),inputVersion:versionOf(input)};
    }
    logs.push({path,key,version});
    return trap(path,opts,()=>{
      if(path==='/api/runs')return store.submit(acceptBusinessInput(data),key,version,h.get('X-Run-Policy')!);
      if(path==='/api/runs/receipt')return store.findReceipt(data,key);
      return JSON.parse(JSON.stringify(store.get(path.split('/').at(-1)!)));
    });
  };
  const tools={request,csv,intake,receipts,runtime,inspectReport,reviewDirection,wait:()=>delay(3)};
  const rows=await prepareRound({text,scan,source,selected,method:'volume'},tools);
  assert.equal(rows.length,count);
  assert.ok(rows.every(r=>r.phase==='ready'&&!r.gaps.length));
  const states:any[]=[];
  const queue=createRoundQueue(rows,tools,s=>states.push(s));
  t.after(()=>{for(const entry of logs)if(entry.version&&entry.key)receipts.closeRequest(entry.version,entry.key)});
  const sends=()=>logs.filter(l=>l.path==='/api/runs');
  return {queue,rows,logs,store,tools,sends,states};
}
test('S07 S08 S28: two workers admit once, pause leaves accepted tasks intact, resume never repeats them',async t=>{
  const {queue:q,rows,states,sends,store,tools}=await setup(t,5);
  assert.equal(q.start(false),true);assert.equal(q.start(false),false);
  assert.ok(q.pause());assert.equal(q.pause(),false);
  await q.idle();
  assert.equal(sends().length,2);assert.ok(q.view().paused);
  assert.equal(q.view().done,2);assert.equal(q.view().queued,3);
  assert.equal(q.resume(),true);assert.equal(q.resume(),false);await q.idle();
  const final=q.view();
  assert.equal(final.done,5);assert.equal(final.active,0);assert.equal(final.queued,0);
  assert.equal(new Set(sends().map(s=>s.key)).size,5);
  assert.deepEqual(sends().map(s=>s.version),rows.map(r=>r.version));
  assert.equal(Math.max(...states.map(s=>s.active)),2);
  assert.equal(store.list().count,5);
  for(const row of final.rows){
    assert.equal(row.phase,'completed');assert.match(row.request,/^[0-9a-f]{8}$/);
    assert.equal(store.get(row.id)!.skuId,row.skuId);
    assert.equal(row.reads,store.get(row.id)!.progress.reads);
    assert.ok(row.outcome);assert.ok(row.recommendation);
  }
  assert.equal(final.reads,final.rows.reduce((n,v)=>n+v.reads,0));
  assert.ok(!JSON.stringify(final).includes('observations'));
  assert.ok(sends().every(e=>!JSON.stringify(final).includes(e.key)));
  assert.equal(q.retry(0),false);
  const same=createRoundQueue([...rows].reverse(),tools);
  same.start(false);await same.idle();
  assert.equal(same.view().shared,5);assert.equal(store.list().count,5);
  assert.deepEqual(same.view().rows.map(r=>r.id),[...final.rows].reverse().map(r=>r.id));
});
test('S06 S07: a partial selection and invalid input do not silently get through',async t=>{
  const {rows,tools,sends}=await setup(t,3);
  const missing={...rows[1],gaps:['price']};
  const q=createRoundQueue([rows[0],missing,{skuId:rows[2].skuId,phase:'blocked',reason:'停'}],tools);
  assert.equal(q.start(false),false);assert.equal(sends().length,0);
  assert.equal(q.start(true),true);await q.idle();
  assert.equal(q.view().done,2);assert.equal(q.view().blocked,1);
  assert.throws(()=>createRoundQueue([],tools));assert.throws(()=>createRoundQueue([rows[0],rows[0]],tools));
  const other=createRoundQueue([{...rows[2],body:rows[1].body}],tools);
  other.start(false);await other.idle();assert.equal(other.view().blocked,1);
  assert.equal(sends().length,2);
});
test('S09 S29: lost ACK then receipt failure and individual recovery never resubmit a file',async t=>{
  let dropped=false,bad=true;
  const {queue:q,sends,logs,store,rows}=await setup(t,3,(url,o,next)=>{
    if(url==='/api/runs'&&!dropped){dropped=true;next();throw Error('lost')}
    if(url==='/api/runs/receipt'&&bad){bad=false;throw Object.assign(Error(),{status:404})}
    return next();
  });
  q.start();await q.idle();assert.equal(q.view().done,2);assert.equal(q.view().unknown,1);
  assert.ok(receipts.pendingReceipt(rows[0].version));
  assert.ok(q.retry(0));assert.equal(q.retry(0),false);await q.idle();
  assert.equal(q.view().unknown,1);
  receipts.closeRequest(rows[0].version,sends()[0]!.key);
  assert.ok(q.retry(0));await q.idle();
  assert.equal(q.view().done,3);assert.equal(q.view().recovered,1);
  assert.equal(sends().length,3);assert.equal(store.list().count,3);
  const lookups=logs.filter(x=>x.path==='/api/runs/receipt');
  assert.deepEqual(lookups.map(v=>v.key),[sends()[0]!.key,sends()[0]!.key]);
});
test('S09 S29: only a verified first refusal may get a new key, timeout or unknown busy can only look up',async t=>{
  let sent=0;
  const {queue:q,sends,store,rows}=await setup(t,2,(path,o,next)=>{
    if(path==='/api/runs'&&sent++<2)throw Object.assign(Error(),{status:429,requestId:sent===1?randomUUID():null,code:'CAPACITY'});
    return next();
  });
  q.start();await q.idle();
  assert.equal(q.view().refused,1);assert.equal(q.view().unknown,1);
  const a=q.view().rows.findIndex(r=>r.phase==='refused'),b=1-a;
  assert.equal(receipts.pendingReceipt(rows[a].version),false);
  assert.equal(receipts.pendingReceipt(rows[b].version),true);
  assert.ok(q.retry(a));assert.ok(q.retry(b));await q.idle();
  assert.equal(q.view().done,1);assert.equal(q.view().unknown,1);
  assert.equal(sends().length,3);
  assert.notEqual(sends()[a]!.key,sends()[2]!.key);assert.equal(store.list().count,1);
});
test('S09 S30: mismatched acceptance, known run lookup failure and task regression keep independent read paths',async t=>{
  let sent=0,bad=true;
  const {queue:q,sends,logs}=await setup(t,2,(path,_o,next)=>{
    if(path==='/api/runs'){
      const r=next();
      return ++sent===1?{...r,skuId:'wrong'}:r;
    }
    if(bad)throw Error('closed');
    return next();
  });
  q.start();await q.idle();
  const a=q.view().rows.findIndex(r=>r.phase==='unknown'),b=1-a;
  assert.equal(q.view().rows[b].phase,'unconfirmed');
  bad=false;
  assert.ok(q.retry(a));assert.ok(q.retry(b));await q.idle();
  assert.equal(q.view().done,2);assert.equal(sends().length,2);
  assert.equal(logs.filter(r=>r.path==='/api/runs/receipt').length,1);
});
test('S29: a pending single-item acknowledgement is looked up even on the first batch attempt',async t=>{
  const {rows,queue:q,store,sends}=await setup(t,1);
  const r=rows[0],key=receipts.claimRequest(r.version).key;
  const task=store.submit(acceptBusinessInput(JSON.parse(r.body)),key,r.version,'reuse');
  receipts.releaseRequest(r.version,key);
  q.start();await q.idle();
  assert.equal(q.view().done,1);assert.equal(q.view().rows[0].id,task.runId);
  assert.equal(q.view().recovered,1);assert.equal(sends().length,0);assert.equal(receipts.pendingReceipt(r.version),false);
});
test('S30: altered receipt, final job, phase, date, evidence or original rows cannot surface a recommendation',async t=>{
  for(const change of [
    (r:any)=>r.inputVersion='1'.repeat(64),(r:any)=>r.skuId='other',
    (r:any)=>r.report.ranking[0].score++,
    (r:any)=>r.report.diagnosisCase.anomalyWindow.start='2001-01-01',
    (r:any)=>r.report.observations[0].source='ignored',
    (r:any)=>r.report.salesSummary.baselineDailyAverage++,
    (r:any)=>r.sourceDeclaration.provenance='xx',
    (r:any)=>r.readTrail.entries=[],
  ]){
    let patch=true;
    const {queue:q,sends}=await setup(t,1,(path,o,next)=>{
      const r=next();
      if(patch&&path!=='/api/runs'&&r.status==='completed')change(r);
      return r;
    });
    q.start();await q.idle();
    assert.equal(q.view().done,0,String(change));
    assert.equal(q.view().rows[0].phase,'unconfirmed');assert.equal(q.view().rows[0].recommendation,undefined);
    patch=false;assert.ok(q.retry(0));await q.idle();
    assert.equal(q.view().done,1);assert.equal(sends().length,1);
  }
});
test('S29: network wrapper rejects unexpected 2xx shapes and captures a verifiable refusal and request identifier',async()=>{
  const id=randomUUID(),calls:any[]=[];
  const stub=async (path,init)=>{
    calls.push(init);
    return Response.json({code:'CAPACITY'},{status:path==='/api/runs'?429:201,headers:{'x-request-id':id,'retry-after':'4'}});
  };
  const ask=roundRequest(stub);
  let seen='';
  await assert.rejects(ask('/api/runs',{method:'POST'},5000,v=>seen=v),{status:429,code:'CAPACITY',requestId:id,retryAfter:4});
  assert.equal(seen,id);assert.equal(calls[0].redirect,'error');assert.equal(calls[0].cache,'no-store');
  await assert.rejects(ask('/api/runs/receipt',{method:'POST'}));
  await assert.rejects(ask('https://example.org/api/runs'));assert.equal(calls.length,2);
});

test('S28: slow digest of the highest priority SKU cannot invert actual first sends',async t=>{
  const {tools,rows,sends}=await setup(t,4);
  const copied=structuredClone(rows);
  const q=createRoundQueue(rows,{...tools,intake:{...intake,browserVersion:async d=>{
    if(d.diagnosisCase.skuId===copied[0].skuId)await delay(36);
    return intake.browserVersion(d);
  }}});
  q.start();
  rows[0].body='';rows[0].version=null;
  await q.idle();
  assert.deepEqual(sends().map(r=>r.version),copied.map(r=>r.version));
  assert.equal(q.view().done,4);
});
test('S30: a stale recommendation in a completed projection must not be shown',async t=>{
  const {queue:q,sends}=await setup(t,1,(path,_o,get)=>{
    const current=get();
    if(current.report)current.report.recommendation='过期建议';
    return current;
  });
  q.start();await q.idle();
  assert.equal(q.view().rows[0].phase,'unconfirmed');
  assert.doesNotMatch(JSON.stringify(q.view()),/过期建议/);
  assert.equal(sends().length,1);
});
test('S28–S30: bounded polling, stale owner and state regression never issue a second submission',async t=>{
  let hold=true,last='queued',readCount=0;
  const {queue:q,sends}=await setup(t,1,(path,o,get)=>{
    const r=get();
    if(path==='/api/runs')return {...r,status:'queued'};
    if(!hold)return r;
    readCount++;
    return {runId:r.runId,inputVersion:r.inputVersion,storeId:r.storeId,caseId:r.caseId,
      skuId:r.skuId,status:last,sourceDeclaration:r.sourceDeclaration};
  });
  q.start();await q.idle();
  assert.equal(q.view().rows[0].phase,'unconfirmed');
  assert.equal(readCount,16);last='running';
  assert.ok(q.retry(0));await q.idle();assert.equal(readCount,32);
  last='queued';assert.ok(q.retry(0));await q.idle();assert.equal(readCount,33);
  hold=false;assert.ok(q.retry(0));await q.idle();assert.equal(q.view().done,1);
  assert.equal(sends().length,1);
});

test('S31: open only a currently available copy of this exact finished report, no fallback by partial identity',async t=>{
  const {queue:q,store,sends}=await setup(t,2);
  q.start();await q.idle();
  const [first,second]=q.view().rows;
  const detail=JSON.parse(JSON.stringify(store.get(first.id)!));
  assert.equal(q.matches(first.id,detail),true);
  assert.equal(q.matches(first.id,null),false);
  assert.equal(q.matches(first.id,store.get(second.id)),false);
  assert.equal(q.matches(first.id,{...detail,status:'queued'}),false);
  const changed=structuredClone(detail);
  changed.report!.recommendation='被其他资料替换';
  changed.dashboard!.run.recommendation=changed.report!.recommendation;
  assert.equal(q.matches(first.id,changed),false);
  assert.equal(q.matches(first.id,{...detail,successorRunId:'run-'+randomUUID()}),true);
  assert.equal(sends().length,2);
});

test('S40: a date pair with the largest delta can differ from the one that invalidates the threshold',async()=>{
  const {reviewWeek}=await import('../scripts/rounds/week.js');
  const check=(before:number[],after:number[])=>reviewWeek([...before,...after].map((value,i)=>({
    metric:'units_sold',observedDate:new Date(Date.UTC(2025,11,23+i)).toISOString().slice(0,10),value
  })).reverse());
  const a=check([500,80,100,100,100,100,20],[440,25,97,97,97,97,17]);
  assert.equal(a.support,6);assert.equal(a.largest.before,'2025-12-23');
  assert.deepEqual(a.changes,[{before:'2025-12-24',after:'2025-12-31',delta:75,base:920}]);
  const b=check([500,0,0,0,0,0,0],[400,0,0,0,0,0,0]);
  assert.equal(b.changes[0].base,0);assert.equal(b.support,6);
  const edge=check(Array(7).fill(10),Array(7).fill(9));assert.deepEqual(edge.changes,[]);
  assert.throws(()=>check([],[]));assert.throws(()=>check([1,2],[3,4]));
});

test('S44–46: take only private completed copies, including while paused and after retention',async t=>{
  const {queue:q,rows,store,sends}=await setup(t,4);
  assert.equal(q.snapshot(),null);
  q.start();q.pause();assert.equal(q.snapshot(),null);await q.idle();
  const partial=q.snapshot();assert.equal(partial.selected,4);assert.equal(partial.rows.length,2);
  for(const [i,record] of partial.rows.entries()){
    assert.deepEqual(Object.keys(record).sort(),['gaps','report']);
    assert.deepEqual(record.report,JSON.parse(JSON.stringify(store.get(q.view().rows[i].id)!.report)));
    assert.deepEqual(record.gaps,[]);
  }
  const bytes=JSON.stringify(partial);
  assert.ok(!bytes.includes(rows[3].skuId)&&!bytes.includes(rows[2].skuId));
  assert.ok(sends().every(l=>!bytes.includes(l.key)));
  partial.rows[0].report.observations[0].value=999;partial.rows[1].gaps.push('price');
  assert.equal(JSON.stringify(q.snapshot()),bytes);
  q.resume();await q.idle();
  const saved=q.snapshot();assert.equal(saved.rows.length,4);
  assert.equal(partial.rows.length,2);
  const full=JSON.stringify(saved);
  await store.shutdown(300);assert.equal(JSON.stringify(q.snapshot()),full);
});
test('S45: unconfirmed and blocked reports are counted but never serialized',async t=>{
  let miss=true;
  const {rows,tools}=await setup(t,4,(url,_opt,get)=>{
    const v=get();if(url==='/api/runs'&&miss){miss=false;throw Error('offline')}return v;
  });
  const q=createRoundQueue([rows[0],rows[1],{phase:'blocked',skuId:'自用商品号',reason:'未核实'}],tools);
  q.start();await q.idle();
  assert.equal(q.view().unknown,1);
  const saved=q.snapshot();assert.equal(saved.selected,3);
  assert.equal(saved.rows.length,1);assert.ok(!JSON.stringify(saved).includes('自用商品号'));
  assert.ok(!JSON.stringify(saved).includes(rows[0].skuId));assert.ok(!JSON.stringify(saved).includes(rows[0].version));
  q.retry(0);await q.idle();assert.equal(q.snapshot().rows.length,2);
  assert.equal(saved.rows.length,1);
});
