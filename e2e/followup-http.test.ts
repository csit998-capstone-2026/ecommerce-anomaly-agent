import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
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

async function service(t:TestContext){
  const dir=await mkdtemp(join(tmpdir(),'desk-test-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const count=await localTokenizer();
  async function open(){
    const server=createDesk(dir,{contextTokenCounter:count});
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
