import assert from 'node:assert/strict';
import {Agent,request} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setImmediate as nextTurn,setTimeout as delay} from 'node:timers/promises';
import {start,meter,prefix,packet,items,idempotent,ref,type Saved,type Server} from '../desk-study/client.ts';
import {matrix,type Row,type Key} from './matrix.ts';

type Meter=ReturnType<typeof meter>;
type Command={path:string;body:object;key:string;version:number};
type Reply={status:number;data:any;reused?:boolean};

async function channel(s:Server,m:Meter,agent:Agent|false,op?:Command){
  const data=op?JSON.stringify(op.body):undefined;
  const headers={'X-Followup':'1',...(op&&data?{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(data)),
    ...idempotent(op.key,op.version)}:{})};
  let reused:boolean|undefined;
  for(let i=0;i<=3;i++){
    m.stats.requests++;
    const reply=await new Promise<Reply>((resolve,reject)=>{
      const req=request(s.base+(op?op.path:prefix+'/stats'),{
        method:op?'POST':'GET',headers,agent,signal:AbortSignal.timeout(12000)
      },res=>{
        const chunks:Buffer[]=[];
        res.on('data',d=>chunks.push(d));
        res.on('error',reject);
        res.on('end',()=>{
          try{
            resolve({status:res.statusCode!,data:JSON.parse(Buffer.concat(chunks).toString()),reused:req.reusedSocket});
          }catch(e){reject(e)}
        });
      });
      req.on('error',reject);req.end(data);
    });
    reused??=reply.reused;
    if(reply.status===503&&reply.data.code==='LEDGER_BUSY'&&i<3){
      m.stats.busy++;await delay(60*(i+1));continue;
    }
    return {...reply,reused};
  }
  throw Error('Too many responses');
}

async function insert(pair:Server[],sample:any,k:Key,n:number):Promise<Row>{
  const m=meter(),primary=pair[k.maker]!,other=pair[1-k.maker]!;
  const note=(owner:string,note:string)=>({owner,note,due:null});
  const first=await m.diagnose(primary,sample,n);
  const created={path:prefix,key:randomUUID(),body:{...note('录入','核对两天售价'),...ref(first)}};
  const {data}=await m.send(primary,created,201);
  const {id}=data;
  assert.deepEqual(data,{id,revision:1,replayed:false});
  assert.deepEqual((await m.send(other,created,200)).data,{...data,replayed:true});
  const conflict=await m.send(other,{...created,body:{...created.body,note:'变更命令'}},409);
  assert.equal(conflict.data.code,'KEY_CONFLICT');
  const second=await m.change(primary,first,4),third=await m.change(primary,second,5);
  const preview=(await m.call(primary,prefix+'/runs/'+third.runId)).data;
  assert.equal(preview.parentId,id);assert.equal(preview.existingId,null);
  assert.deepEqual(preview.via.map(ref),[ref(second)]);assert.deepEqual(ref(preview.source),ref(third));
  const linked={key:randomUUID(),path:items(id),version:1,body:{action:'attach',...ref(third),via:[ref(second)],...note('录入','两份补查')}};
  assert.deepEqual((await m.send(primary,linked,201)).data,{id,revision:3,replayed:false});
  const replay=await m.send(pair[k.receipt]!,linked,200);
  assert.deepEqual(replay.data,{id,revision:3,replayed:true});
  const ops=['甲','乙'].map(owner=>({key:randomUUID(),path:items(id),version:3,body:{...note(owner,'核实中'),action:'start'}}));
  const agents=k.method==='warm'?pair.map(()=>new Agent({keepAlive:true,maxSockets:1})):[];
  const results:Reply[]=[];
  try{
    if(k.method==='warm'){
      const prepared=await Promise.all(pair.map((s,i)=>channel(s,m,agents[i]!)));
      assert.ok(prepared.every(r=>r.status===200&&r.reused===false));
      await nextTurn();
    }else if(k.method==='turn')await nextTurn();
    const issue=(j:number)=>k.method==='fresh'||k.method==='warm'?
      channel(pair[j]!,m,agents[j]??false,ops[j]!):m.send(pair[j]!,ops[j]!,0);
    const ordered=await Promise.all([issue(k.first),issue(1-k.first)]);
    results[k.first]=ordered[0];results[1-k.first]=ordered[1];
  }finally{for(const a of agents)a.destroy()}
  const reuse=k.method==='warm'||k.method==='fresh'?results.map(r=>r.reused!):null;
  const winner=results.findIndex(x=>x.status===201);
  assert.ok(winner===0||winner===1);
  const late=results[1-winner]!;
  assert.deepEqual(results[winner]!.data,{id,revision:4,replayed:false});
  assert.equal(late.status,412);assert.equal(late.data.code,'STALE_EDIT');assert.equal(late.data.itemId,id);
  const confirm=await m.send(pair[1-winner]!,ops[winner]!,200);
  assert.deepEqual(confirm.data,{id,revision:4,replayed:true});
  const empty=await m.call(pair[winner]!,prefix+'/receipt',{},idempotent(ops[1-winner]!.key),404);
  assert.equal(empty.data.code,'UNKNOWN_RECEIPT');
  const saved:Saved={id,created,linked,refs:[first,second,third].map(ref),sku:first.skuId,owner:ops[winner]!.body.owner,revision:4};
  const [a,b]=await Promise.all(pair.map(s=>m.history(s,saved)));
  assert.deepEqual(a,b);
  const {tasks,reads,requests,busy,historyChecks}=m.stats;
  return {...k,winner,statuses:results.map(r=>r.status),confirm:[confirm.status,empty.status],version:4,
    attempts:requests,busy,checks:historyChecks,tasks,reads,reuse};
}

export async function run(short:boolean,put:(row:Row)=>Promise<void>){
  const sample=await packet(),final=[];
  for(const trials of Map.groupBy(matrix(short),r=>r.pair).values()){
    const root=await mkdtemp(join(tmpdir(),'ledger-order-')),pair:Server[]=[];
    try{
      await mkdir(join(root,'data'),{mode:0o700});
      pair.push(await start(root));pair.push(await start(root));
      for(const [i,k] of trials.entries())await put(await insert(pair,sample,k,i+1));
      const m=meter();
      const n=trials.length;
      const [a,b]=await Promise.all(pair.map(async s=>{
        const total=(await m.call(s,prefix+'/stats')).data.totals;
        assert.deepEqual(total,{items:n,events:n*4,closed:0});
        const data=(await m.call(s,prefix)).data;
        assert.equal(data.count,n);assert.ok(data.items.every((o:any)=>o.revision===4&&o.status==='working'));
        const {counts,adapters}=(await m.call(s,'/api/operations')).data;
        assert.equal(counts.accepted,3*n/2);assert.equal(adapters.calls,18*n/2);
        return {total,data};
      }));
      assert.deepEqual(a,b);
      final.push(a!.total);
    }finally{
      const done=await Promise.allSettled(pair.map(s=>s.stop()));
      await rm(root,{recursive:true,force:true});
      assert.ok(done.every(r=>r.status==='fulfilled'));
    }
  }
  return final;
}
