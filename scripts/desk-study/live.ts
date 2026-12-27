import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {prefix,items,ref,idempotent,packet,start,meter,type Saved,type Server} from './client.ts';
import {settings,line,type Mode} from './review.ts';

type Meter=ReturnType<typeof meter>;
const note=(owner:string,note:string)=>({owner,note,due:null});
const draft=(job:any)=>({path:prefix,key:randomUUID(),body:{...note('录入','核对两天售价'),...ref(job)}});
async function closeItem(server:Server,entry:Saved,reader:Meter){
  const ack=await reader.send(server,{path:items(entry.id),key:randomUUID(),version:4,
    body:{...note(entry.owner,'完成本次核实'),action:'finish'}},201);
  assert.deepEqual(ack.data,{id:entry.id,revision:5,replayed:false});
  entry.revision=5;return ack.status;
}
async function totals(pair:Server[],reader:Meter){
  const [a,b]=await Promise.all(pair.map(s=>reader.call(s,prefix+'/stats')));
  assert.deepEqual(a!.data.totals,b!.data.totals);
  return a!.data.totals;
}
async function verify(pair:Server[],m:Meter,record:Saved){
  const [a,b]=await Promise.all(pair.map(s=>m.history(s,record)));
  assert.deepEqual(a,b);
}
async function insert(pair:Server[],n:number,raw:any,m:Meter){
  const primary=pair[(n-1)%2]!,other=pair[n%2]!;
  const first=await m.diagnose(primary,raw,n);
  const created=draft(first);
  const one=await m.send(primary,created,201);
  const id=one.data.id;
  assert.deepEqual(one.data,{id,revision:1,replayed:false});
  const again=await m.send(other,created,200);
  assert.deepEqual(again.data,{id,revision:1,replayed:true});
  const conflict=await m.send(other,{...created,body:{...created.body,note:'变更命令'}},409);
  assert.equal(conflict.data.code,'KEY_CONFLICT');
  const second=await m.change(primary,first,4);
  const third=await m.change(primary,second,5);
  const preview=(await m.call(primary,prefix+'/runs/'+third.runId)).data;
  assert.equal(preview.existingId,null);assert.equal(preview.parentId,id);
  assert.deepEqual(preview.via.map(ref),[ref(second)]);
  assert.deepEqual(ref(preview.source),ref(third));
  const linked={key:randomUUID(),path:items(id),version:1,body:{action:'attach',...ref(third),
    via:[ref(second)],...note('录入','两份补查')}};
  const both=await m.send(primary,linked,201);
  const replay=await m.send(other,linked,200);
  assert.deepEqual(both.data,{id,revision:3,replayed:false});
  assert.deepEqual(replay.data,{id,revision:3,replayed:true});
  const ops=['甲','乙'].map(owner=>({key:randomUUID(),path:items(id),version:3,
    body:{...note(owner,'核实中'),action:'start'}}));
  const results=await Promise.all(pair.map((s,k)=>m.send(s,ops[k]!,0)));
  const winner=results.findIndex(v=>v.status===201);
  assert.ok(winner===0||winner===1);
  const ok=results[winner]!,late=results[1-winner]!;
  assert.deepEqual(ok.data,{id,revision:4,replayed:false});
  assert.equal(late.status,412);assert.equal(late.data.code,'STALE_EDIT');assert.equal(late.data.itemId,id);
  const empty=await m.call(other,prefix+'/receipt',{},idempotent(ops[1-winner]!.key),404);
  assert.equal(empty.data.code,'UNKNOWN_RECEIPT');
  const statuses=[one.status,again.status,conflict.status,both.status,replay.status,ok.status,late.status,empty.status];
  const entry:Saved={id,sku:first.skuId,refs:[first,second,third].map(ref),owner:ops[winner]!.body.owner,created,linked,revision:4};
  if(n%2===0)statuses.push(await closeItem(other,entry,m));
  await verify(pair,m,entry);
  return {entry,statuses,winner};
}

async function replace(servers:Server[],index:number,root:string,m:Meter){
  servers[index]=await start(root);
  assert.equal((await m.call(servers[index]!,'/api/runs')).data.count,0);
}

async function finish(pair:Server[],root:string,records:Saved[],raw:any,m:Meter){
  const statuses:number[]=[];
  if(records.length===500){
    const job=await m.diagnose(pair[0]!,raw,501);
    const cmd=draft(job);
    const refused=await m.send(pair[0]!,cmd,409);
    const absent=await m.call(pair[1]!,prefix+'/receipt',{},idempotent(cmd.key),404);
    assert.equal(refused.data.code,'ITEM_LIMIT');assert.equal(absent.data.code,'UNKNOWN_RECEIPT');
    statuses.push(refused.status,absent.status);
  }
  statuses.push(await closeItem(pair[1]!,records[0]!,m));
  await Promise.all(pair.map(v=>v.stop()));
  await replace(pair,0,root,m);await replace(pair,1,root,m);
  let verified=0;
  for(const record of records){
    await m.confirm(pair[(verified+1)%2]!,record);
    await verify(pair,m,record);verified++;
  }
  const [a,b]=await Promise.all(pair.map(s=>m.call(s,prefix)));
  assert.deepEqual(a!.data,b!.data);
  assert.equal(a!.data.count,records.length);
  const versions=new Map(records.map(r=>[r.id,r.revision]));
  assert.equal(versions.size,records.length);
  for(const item of a!.data.items){
    assert.equal(versions.get(item.id),item.revision);
    assert.ok(versions.delete(item.id));
  }
  assert.equal(versions.size,0);
  return {verified,reopens:2,statuses};
}

export async function measure(mode:Mode,stamp:string,write:(s:string)=>Promise<void>){
  const {limit,rotate,pause}=settings(mode);
  const raw=await packet();
  const root=await mkdtemp(join(tmpdir(),'ledger-measure-'));
  const pair:Server[]=[],records:Saved[]=[];
  let signature='0'.repeat(64),n=1;
  async function put(event:unknown){
    const row=line(event,signature);
    await write(row);
    signature=JSON.parse(row).digest;
  }
  try{
    await mkdir(join(root,'data'));
    pair.push(await start(root));pair.push(await start(root));
    const epoch=Date.now(),origin=performance.now();
    const time=()=>Math.floor(performance.now()-origin);
    let target=0;
    await put({kind:'header',mode,stamp,when:new Date(epoch).toISOString()});
    try{
      for(;n<=limit+1;n++){
        while(time()<target)await delay(Math.max(1,target-time()));
        const begin=time();
        const base={n,start:begin,wall:Date.now()-epoch};
        target=begin+pause;
        const m=meter();
        let result;
        if(n<=limit){
          const {entry,winner,statuses}=await insert(pair,n,raw,m);
          records.push(entry);
          let reopens=0;
          if(n%rotate===0){
            const k=(n/rotate-1)%2;
            await pair[k]!.stop();await replace(pair,k,root,m);reopens++;
            await m.confirm(pair[k]!,records[0]!);await m.confirm(pair[k]!,entry);
          }
          result={kind:'row',winner,statuses,reopens,revision:entry.revision};
        }else result={kind:'footer',...await finish(pair,root,records,raw,m)};
        const actual=await totals(pair,m);
        const size=records.length,extra=Number(n>limit);
        assert.deepEqual(actual,{items:size,events:4*size+Math.floor(size/2)+extra,closed:Math.floor(size/2)+extra});
        await put({...base,...result,...m.stats,...actual,ms:time()-begin});
      }
    }catch(e){await put({kind:'failed',n});throw e}
  }finally{
    await Promise.allSettled(pair.map(s=>s.stop()));
    await rm(root,{recursive:true,force:true});
  }
}
