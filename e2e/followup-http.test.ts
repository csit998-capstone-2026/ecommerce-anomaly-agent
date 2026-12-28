import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {createDesk} from '../scripts/followup/server.ts';
import {localTokenizer} from '../src/experiments/replay.ts';

const root='/api/followup';
const key=(k:string=randomUUID())=>({'Idempotency-Key':k});
const expect=(version:number)=>({...key(),'If-Match':'"'+version+'"'});
const form={owner:'小林',note:'按渠道核实转化',due:'2027-01-02'};
const ref=({runId,inputVersion}:any)=>({runId,inputVersion});

async function service(t:TestContext,limit=20){
  const dir=await mkdtemp(join(tmpdir(),'desk-test-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const count=await localTokenizer();
  async function open(){
    const server=createDesk(dir,{contextTokenCounter:count,maxRecords:limit});
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>server.shutdown());
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port;
    async function call(path:string,body?:unknown,headers:Record<string,string>={},status=200){
      const post=body!==undefined;
      const r=await fetch(base+path,{method:post?'POST':'GET',
        headers:{'content-type':'application/json','X-Followup':'1',...headers},signal:AbortSignal.timeout(5000),
        body:post?(typeof body==='string'?body:JSON.stringify(body)):undefined});
      const data=await r.json();
      if(status)assert.equal(r.status,status,JSON.stringify(data).slice(0,120));
      return {status:r.status,data,tag:r.headers.get('etag'),request:r.headers.get('x-request-id')};
    }
    async function completed(id:string){
      for(let i=0;i<120;i++){
        const {data}=await call('/api/runs/'+id);
        if(data.status==='completed')return data;
        await wait(10);
      }
      throw Error('Diagnosis not ready');
    }
    async function diagnose(path='/api/datasets/samples/02'){
      const d=await call(path);
      return completed((await call('/api/runs',d.data,key(),202)).data.runId);
    }
    return {base,call,diagnose,completed,stop:()=>server.shutdown()};
  }
  return {open,...await open()};
}
test('F01/F04/F05/F08: real HTTP races, restart without original report and stale edit protection',async t=>{
  const desk=await service(t),{call}=desk;
  const [first,second]=await Promise.all([desk.diagnose(),desk.diagnose()]);
  assert.notEqual(first.runId,second.runId);assert.equal(first.inputVersion,second.inputVersion);
  const body={...form,...ref(first)};
  const headers=key();
  const preview=await call(root+'/runs/'+first.runId);
  assert.equal(preview.data.source.inputVersion,first.inputVersion);
  assert.equal(preview.data.existingId,null);
  assert.equal((await call(root)).data.items.length,0);
  const create=await Promise.all(Array.from({length:12},()=>call(root,body,headers,0)));
  const id=create[0]!.data.id;
  assert.ok(id);
  assert.equal(create.filter(r=>r.status===201).length,1);
  assert.equal(create.filter(r=>r.status===200&&r.data.replayed).length,11);
  assert.ok(create.every(r=>r.data.id===id&&r.request));
  assert.equal((await call(root+'/runs/'+second.runId)).data.existingId,id);
  const dupe=await call(root,{...form,...ref(second)},key(),409);
  assert.equal(dupe.data.code,'ALREADY_REGISTERED');assert.equal(dupe.data.itemId,id);
  const item=root+'/items/'+id;
  const start=await call(item);
  assert.equal(start.tag,'"1"');
  const edits=await Promise.all(Array.from({length:8},(_,i)=>call(item,{...form,note:'执行 '+i,action:'start'},expect(1),0)));
  assert.equal(edits.filter(r=>r.status===201).length,1);
  assert.equal(edits.filter(r=>r.status===412&&r.data.code==='STALE_EDIT').length,7);
  assert.equal((await call(item)).tag,'"2"');
  await desk.stop();const next=await desk.open();
  assert.equal((await next.call('/api/runs')).data.count,0);
  assert.deepEqual((await next.call(root,body,headers)).data,{id,revision:1,replayed:true});
  assert.deepEqual((await next.call(root+'/receipt',{},headers)).data,{id,revision:1,replayed:true});
  assert.equal((await next.call(root,body,key(),404)).data.code,'RUN_GONE');
  assert.equal((await next.call(root,{...body,note:'修改'},headers,409)).data.code,'KEY_CONFLICT');
  const old=(await next.call(item)).data.history;
  assert.equal(old.length,2);
  await next.call(item,{...form,note:'复核完成',action:'finish',due:null},expect(2),201);
  const current=(await next.call(root)).data.items[0];
  assert.equal(current.status,'closed');
  assert.equal(current.revision,3);
  assert.ok(!/observations|trace|fetch|tool_decision|prompt|sourceUpdatedAt/.test(JSON.stringify(current)));
  const stats=(await next.call(root+'/stats')).data;
  assert.deepEqual(stats.totals,{items:1,events:3,closed:1});
  assert.equal(stats.session.written,1);
  assert.ok(!JSON.stringify(stats).includes(form.owner));
  assert.equal((await next.call('/api/operations')).data.adapters.calls,0);
});
test('F02/F06: gap, supplemental price, superseded original, attached history keeps both judgments',async t=>{
  const {call,diagnose,completed}=await service(t);
  const before=await diagnose('/api/datasets/examples/gap');
  const {id}=(await call(root,{...form,...ref(before)},key(),201)).data;
  const path='/api/runs/'+before.runId+'/supplements',v={'X-Input-Version':before.inputVersion};
  const fill=before.supplementPlan.demo;
  const preview=(await call(path+'/preview',fill,v)).data;
  const after=await completed((await call(path,fill,{...v,...key(),'X-Revision-Version':preview.inputVersion},202)).data.runId);
  assert.equal((await call(root+'/runs/'+before.runId,undefined,{},409)).data.code,'SUPERSEDED');
  assert.equal((await call(root+'/runs/'+after.runId)).data.parentId,id);
  assert.equal((await call(root,{...form,...ref(after)},key(),409)).data.code,'PARENT_REGISTERED');
  const item=root+'/items/'+id;
  await call(item,{...form,action:'attach',...ref(after)},expect(1),201);
  const records=(await call(item)).data.history;
  assert.deepEqual(records.map((x:any)=>x.source.outcome),['uncertain','investigate']);
  assert.equal(records[0].source.cause,null);
  assert.equal(records[1].source.inputVersion,after.inputVersion);
  assert.equal(records[1].source.parentVersion,before.inputVersion);
  assert.equal((await call(root)).data.items.length,1);
});
test('F02/F09: reject unverifiable, foreign, overlarge and stale requests before writes',async t=>{
  const {call,diagnose,base}=await service(t);
  assert.equal((await fetch(base+root)).status,403);
  await call(root,undefined,{origin:'https://unrelated.invalid'},403);
  await call(root+'?full=true',undefined,{},400);
  const r=await diagnose();
  const data={...ref(r),...form};
  await call(root,{...data,status:'closed'},key(),400);
  await call(root,{...data,note:'很'.repeat(9000)},key(),413);
  await call(root,data,{...key(),origin:'null'},403);
  await call(root,data,{...key(),'content-type':'text/plain'},415);
  await call(root,data,{},428);
  await call(root,{...data,inputVersion:'0'.repeat(64)},key(),409);
  await call(root,'{"x":1,"x":2}',key(),400);
  await call(root+'/receipt',{},key(),404);
  assert.equal((await call(root)).data.items.length,0);
  assert.deepEqual((await call(root+'/stats')).data.totals,{items:0,events:0,closed:0});
});

async function later(desk:Awaited<ReturnType<typeof service>>,job:any,day:number,price=415){
  const v={'X-Input-Version':job.inputVersion},path='/api/runs/'+job.runId+'/supplements';
  const fill={source:'合成价格表',sourceUpdatedAt:'2024-11-27T02:00:00Z',fetchedAt:'2024-11-27T03:00:00Z',
    entries:[{metric:'price',observedDate:'2024-11-0'+day,value:price}]};
  const next=(await desk.call(path+'/preview',fill,v)).data.inputVersion;
  return desk.completed((await desk.call(path,fill,{...v,...key(),'X-Revision-Version':next},202)).data.runId);
}
async function rootJob(desk:Awaited<ReturnType<typeof service>>){
  const sample=JSON.parse(await readFile('examples/two-price-gaps.json','utf8'));
  return desk.completed((await desk.call('/api/runs',sample,key(),202)).data.runId);
}

test('F15/F17/F19: two price fixes in succession are one controlled, replayable request to the existing item',async t=>{
  const desk=await service(t);
  const a=await rootJob(desk);
  const {id}=(await desk.call(root,{...form,...ref(a)},key(),201)).data;
  const path=root+'/items/'+id;
  const b=await later(desk,a,4),c=await later(desk,b,5,420);
  const preview=(await desk.call(root+'/runs/'+c.runId)).data;
  assert.equal(preview.parentId,id);
  assert.equal(preview.existingId,null);assert.deepEqual(preview.via.map(ref),[ref(b)]);
  assert.deepEqual(preview.changes,[
    {runId:b.runId,items:[{metric:'price',observedDate:'2024-11-04'}]},
    {runId:c.runId,items:[{metric:'price',observedDate:'2024-11-05'}]}]);
  assert.equal((await desk.call(root+'/items/'+id,{...form,action:'attach',...ref(c),via:[ref(b)],changes:preview.changes},expect(1),400)).data.code,'INVALID_FORM');
  assert.equal((await desk.call(root+'/runs/'+b.runId,undefined,{},409)).data.code,'SUPERSEDED');
  assert.equal((await desk.call(root,{...form,...ref(c)},key(),409)).data.code,'PARENT_REGISTERED');
  const body={...form,action:'attach',...ref(c)};
  assert.equal((await desk.call(path,body,expect(1),409)).data.code,'PATH_CHANGED');
  const command={...body,via:[ref(b)]};
  const headers=expect(1);
  const replies=await Promise.all(Array.from({length:8},()=>desk.call(path,command,headers,0)));
  assert.equal(replies.filter(r=>r.status===201).length,1);
  assert.equal(replies.filter(r=>r.status===200&&r.data.replayed).length,7);
  assert.ok(replies.every(r=>r.data.revision===3&&r.data.id===id));
  const conflict=await desk.call(path,command,expect(1),412);
  assert.equal(conflict.data.code,'STALE_EDIT');
  assert.equal((await desk.call(path,{...command,via:[ref(a)]},headers,409)).data.code,'KEY_CONFLICT');
  const history=await desk.call(path);
  assert.ok(!JSON.stringify(history.data).includes('observedDate')&&!JSON.stringify(history.data).includes('changes'));
  assert.equal(history.tag,'"3"');assert.deepEqual(history.data.history.map((x:any)=>ref(x.source)),[a,b,c].map(ref));
  assert.equal((await desk.call(root)).data.count,1);
  const stats=(await desk.call(root+'/stats')).data;
  assert.equal(stats.session.batches,1);assert.equal(stats.session.batchReports,2);assert.equal(stats.session.written,2);
  assert.equal(stats.totals.events,3);
  assert.ok(!JSON.stringify(stats).includes(a.inputVersion));
  await desk.stop();
  const restart=await desk.open();
  const ack=await restart.call(path,command,headers);
  assert.deepEqual(ack.data,{id,revision:3,replayed:true});
  assert.equal((await restart.call(root)).data.count,1);
  const ancestor=await rootJob(restart);
  const other=await later(restart,ancestor,4,419);
  assert.equal((await restart.call(root+'/runs/'+other.runId)).data.parentId,id);
  assert.equal((await restart.call(path,{...form,action:'attach',...ref(other)},expect(3),409)).data.code,'NOT_SUCCESSOR');
});

test('F16: starting with the current report reserves its earlier input across process restarts',async t=>{
  const desk=await service(t);
  const a=await rootJob(desk),b=await later(desk,a,4),c=await later(desk,b,5,420);
  const {id}=(await desk.call(root,{...form,...ref(c)},key(),201)).data;
  await desk.stop();
  const restart=await desk.open();
  const base=await rootJob(restart);
  assert.equal((await restart.call(root+'/runs/'+base.runId)).data.relatedId,id);
  const conflict=await restart.call(root,{...form,...ref(base)},key(),409);
  assert.equal(conflict.data.code,'RELATED_REGISTRATION');assert.equal(conflict.data.itemId,id);
  const sibling=await later(restart,base,4,418);
  assert.equal((await restart.call(root+'/runs/'+sibling.runId)).data.relatedId,id);
  assert.equal((await restart.call(root,{...form,...ref(sibling)},key(),409)).data.code,'RELATED_REGISTRATION');
  assert.equal((await restart.call(root)).data.count,1);
  assert.equal((await restart.call(root+'/items/'+id)).data.history.length,1);
});

test('F17: an evicted unregistered intermediate blocks, but a durable directly linked version still works',async t=>{
  for(const register of [false,true]){
    const desk=await service(t,2);
    const a=await rootJob(desk);
    const {id}=(await desk.call(root,{...form,...ref(a)},key(),201)).data;
    const b=await later(desk,a,4),path=root+'/items/'+id;
    if(register)await desk.call(path,{...form,action:'attach',...ref(b)},expect(1),201);
    const c=await later(desk,b,5,420);
    await desk.diagnose();
    await desk.call('/api/runs/'+b.runId,undefined,{},404);
    if(register){
      assert.equal((await desk.call(root+'/runs/'+c.runId)).data.parentId,id);
      await desk.call(path,{...form,action:'attach',...ref(c)},expect(2),201);
    }else{
      assert.equal((await desk.call(root+'/runs/'+c.runId,undefined,{},409)).data.code,'MISSING_LINK');
      assert.equal((await desk.call(root,{...form,...ref(c)},key(),409)).data.code,'MISSING_LINK');
    }
    assert.equal((await desk.call(root)).data.count,1);
    assert.equal((await desk.call(path)).data.history.length,register?3:1);
  }
});
