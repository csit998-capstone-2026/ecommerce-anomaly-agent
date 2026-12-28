import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';

export async function start(root:string){
  const cp=fork(fileURLToPath(new URL('./worker.ts',import.meta.url)),[root],
    {execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
  const exit=once(cp,'exit');
  const stop=async()=>{if(cp.connected)cp.disconnect();assert.equal((await exit)[0],0)};
  try{
    const first=once(cp,'message',{signal:AbortSignal.timeout(20_000)}).then(([v])=>v);
    const base=await Promise.race([first,exit.then(()=>{throw Error('Desk unavailable')})]);
    assert.ok(typeof base==='string'&&/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(base));
    return {base,stop};
  }catch(e){if(cp.connected)cp.disconnect();throw e}
}
export type Server=Awaited<ReturnType<typeof start>>;
type Ref={runId:string;inputVersion:string};
export const packet=async()=>JSON.parse(await readFile('examples/two-price-gaps.json','utf8'));
export const prefix='/api/followup';
export const items=(id:string)=>prefix+'/items/'+id;
export const idempotent=(key:string,revision?:number)=>({'Idempotency-Key':key,...(revision?{'If-Match':JSON.stringify(String(revision))}:{})});
type Form={key:string;path:string;body:object;version?:number};
export type Saved={id:string;sku:string;refs:Ref[];created:Form;linked:Form;revision:number;owner:string};
export const ref=(job:Ref)=>({runId:job.runId,inputVersion:job.inputVersion});

export function meter(){
  const stats={requests:0,busy:0,tasks:0,reads:0,recoveries:0,historyChecks:0};
  async function call(server:Server,path:string,body?:object,headers:Record<string,string>={},status=200){
    for(let i=0;;i++){
      const r=await fetch(server.base+path,{method:body===undefined?'GET':'POST',headers:{
        'Content-Type':'application/json','X-Followup':'1',...headers},body:JSON.stringify(body),
        signal:AbortSignal.timeout(12000),redirect:'error'});
      stats.requests++;
      const data=await r.json();
      if(r.status===503&&data.code==='LEDGER_BUSY'&&i<3){stats.busy++;await delay(60*(i+1));continue}
      if(status)assert.equal(r.status,status,'Unexpected response for study step');
      return {status:r.status,data};
    }
  }
  async function run(server:Server,route:string,body:object,headers={}){
    const ack=await call(server,route,body,{...idempotent(randomUUID()),...headers},202);
    for(let i=0;i<250;i++){
      const {data:j}=await call(server,'/api/runs/'+ack.data.runId);
      if(['queued','running'].includes(j.status)){await delay(8);continue}
      assert.equal(j.status,'completed');assert.equal(j.readTrail.omitted,0);
      assert.equal(j.report.runId,j.runId);assert.equal(j.report.inputVersion,j.inputVersion);
      stats.tasks++;stats.reads+=j.readTrail.entries.length;
      return j;
    }
    throw Error('Diagnosis timed out');
  }
  async function diagnose(server:Server,raw:any,n:number){
    const data=structuredClone(raw);
    for(const r of [data.diagnosisCase,...data.observations]){
      r.skuId+='-'+n;r.caseId+='-'+n;
    }
    const job=await run(server,'/api/runs',data);
    assert.equal(job.skuId,data.diagnosisCase.skuId);
    return job;
  }
  async function change(server:Server,from:Ref,day:4|5){
    const patch={source:'本机合成',sourceUpdatedAt:'2024-11-27T02:00:00Z',fetchedAt:'2024-11-27T03:00:00Z',
      entries:[{metric:'price',observedDate:'2024-11-0'+day,value:day===4?415:420}]};
    const path='/api/runs/'+from.runId+'/supplements',guard={'X-Input-Version':from.inputVersion};
    const {data}=await call(server,path+'/preview',patch,guard);
    const child=await run(server,path,patch,{...guard,'X-Revision-Version':data.inputVersion});
    assert.equal(child.inputVersion,data.inputVersion);assert.equal(child.parentRunId,from.runId);
    return child;
  }
  async function history(server:Server,record:Saved){
    const {id,sku,refs,owner,revision}=record;
    const rows=(await call(server,items(id))).data.history;
    assert.equal(rows.length,revision);
    for(const [i,row] of rows.entries()){
      assert.equal(row.id,id);assert.equal(row.revision,i+1);
      assert.equal(row.source.skuId,sku);assert.deepEqual(ref(row.source),refs[Math.min(i,2)]);
      assert.equal(row.action,['create','attach','attach','start','finish'][i]);
      assert.equal(row.status,i<3?'pending':i===3?'working':'closed');
      assert.equal(row.source.outcome,i<2?'uncertain':'investigate');
      assert.equal(row.source.cause,i<2?null:'conversion_decline');
      if(i>=3)assert.equal(row.owner,owner);
    }
    stats.historyChecks++;
    return rows;
  }
  const send=(server:Server,cmd:Form,status:number)=>call(server,cmd.path,cmd.body,idempotent(cmd.key,cmd.version),status);
  async function confirm(server:Server,item:Saved){
    for(const [i,cmd] of [item.created,item.linked].entries()){
      const ack=await send(server,cmd,200);
      assert.deepEqual(ack.data,{id:item.id,revision:i?3:1,replayed:true});
      const lookup=await call(server,prefix+'/receipt',{},idempotent(cmd.key));
      assert.deepEqual(lookup.data,ack.data);stats.recoveries++;
    }
  }
  return {stats,call,diagnose,change,history,send,confirm};
}
