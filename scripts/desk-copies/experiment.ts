import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {meter,start,packet,ref,items,prefix,type Server} from '../desk-study/client.ts';
import {openLedger} from '../followup/ledger.ts';
import {keyDigest,type Entry} from '../followup/model.ts';
import {location,makeCopy,recoverCopy,type Manifest} from './files.ts';
import {preload,actions,line,size,condition,expected,reviewRows,type Mode} from './results.ts';

type Http=ReturnType<typeof meter>;
type Request=Parameters<Http['send']>[1];
type Order=ReturnType<typeof condition>['order'];
type Customer={id:string;rows:Entry[];keys:string[]};
const inside=fileURLToPath(new URL('./inside.ts',import.meta.url));
const depths=[1,3,4,5];
const form={owner:'演练',note:'核对本周同一批商品',due:null};

function crossTime(root:string,server:Server,cmd:Request,order:Order,m:Http){
  const origin=performance.now(),now=()=>Math.round(1000*(performance.now()-origin));
  const when={call:0,begin:0,part:0,copied:0,done:0,send:0,ack:0,verified:0};
  let remaining=0,job:Promise<Awaited<ReturnType<Http['send']>>>|undefined;
  let forced:Awaited<ReturnType<Http['send']>>|undefined,failed=false;
  async function send(){
    when.send=now();const out=await m.send(server,cmd,201);when.ack=now();return out;
  }
  function insert(){
    try{
      when.send=now();
      const raw=execFileSync(process.execPath,[inside],{encoding:'utf8',stdio:['pipe','pipe','ignore'],
        input:JSON.stringify({base:server.base,cmd}),timeout:10000});
      when.ack=now();
      const v=JSON.parse(raw);forced=v.result;m.stats.requests+=v.requests;m.stats.busy+=v.busy;
    }catch{failed=true}
  }
  async function run(){
    if(order==='prior')forced=await send();
    when.call=now();
    const copy=await makeCopy(root,(label,pending)=>{
      if(label==='begin'){
        when.begin=now();
        if(order==='concurrent'){job=send();void job.catch(()=>{})}
      }else if(label==='copied')when.copied=now();
      else if(!remaining){
        remaining=pending;when.part=now();if(order==='part')insert();
      }
    });
    when.done=now();
    if(order==='later')forced=await send();
    assert.ok(remaining>0&&!failed,'Missing page or interleaved client failed');
    const answer=job?await job:forced;
    assert.ok(answer);assert.equal(answer.status,201);
    return {copy,answer,when,remaining,now};
  }
  return run();
}

async function inspect(root:string,copy:Manifest,history:Customer[],depth:number){
  const recovered=await recoverCopy(root,copy.id);
  assert.deepEqual(recovered.counts,expected(history.length-1,depth));
  const db=openLedger(join(location(root,'recovery',recovered.id),'data/local/followup'));
  try{
    const reviewed={history:0,versions:0,receipts:0};
    for(const [i,item] of history.entries()){
      const n=i===history.length-1?depth:5;
      assert.deepEqual(db.history(item.id),item.rows.slice(0,n));reviewed.history++;
      for(const [k,key] of item.keys.entries()){
        const revision=depths[k]!;
        assert.deepEqual(db.find(keyDigest(key)),n<revision?null:{id:item.id,revision,replayed:true});reviewed.receipts++;
      }
      for(let j=0;j<3;j++){
        assert.equal(db.binding(item.rows[j]!.source.inputVersion),j<n?item.id:null);reviewed.versions++;
      }
    }
    return reviewed;
  }finally{db.close()}
}
export async function measure(stamp:string,mode:Mode,emit?:(s:string)=>Promise<void>){
  const root=await mkdtemp(join(tmpdir(),'desk-rotation-'));
  const rows:Customer[]=[],pair:Server[]=[];
  const trace:string[]=[];
  const put=async(obj:object)=>{const s=line(obj);trace.push(s);await emit?.(s)};
  const m=meter();let busy=0;
  try{
    await put({kind:'start',mode,stamp});
    await mkdir(join(root,'data'));pair.push(await start(root));pair.push(await start(root));
    const sample=await packet();
    for(let total=1;total<=preload+size(mode);total++){
      const n=total-preload,control=n>0?condition(n):null;
      const made=(total-1)%2;
      const primary=pair[made]!;
      const base=await m.diagnose(primary,sample,total);
      let id='',result:Awaited<ReturnType<typeof crossTime>>|undefined;
      const keys:string[]=[];
      let source=ref(base);
      const targets=[source];
      let replay=0;
      for(const [i,action] of actions.entries()){
        const index=(made+Number(i>=2))%2;
        const own=pair[index]!,other=pair[1-index]!;
        const key=randomUUID();keys.push(key);
        let cmd:Request;
        if(action==='create')cmd={path:prefix,key,body:{...form,...source}};
        else if(action==='attach'){
          const second=ref(await m.change(primary,source,4));
          source=ref(await m.change(primary,second,5));targets.push(second,source);
          cmd={path:items(id),key,version:1,body:{action,...form,...source,via:[second]}};
        }else cmd={path:items(id),key,version:depths[i-1],body:{...form,action}};
        const selected=control?.action===action;
        if(selected){
          assert.equal(index,control.writer);
          result=await crossTime(root,own,cmd,control.order,m);
        }
        const ack=selected?result!.answer:await m.send(own,cmd,201);
        if(i===0)id=ack.data.id;
        assert.deepEqual(ack.data,{id,revision:depths[i],replayed:false});
        const seen=await m.send(other,cmd,200);
        assert.deepEqual(seen.data,{id,revision:depths[i],replayed:true});
        if(selected)replay=seen.status;
      }
      const [left,right]=await Promise.all(pair.map(server=>m.call(server,items(id))));
      assert.deepEqual(left!.data.history,right!.data.history);
      const events=left!.data.history as Entry[];
      assert.equal(events.length,5);
      for(const [k,e] of events.entries()){
        assert.equal(e.action,['create','attach','attach','start','finish'][k]);assert.equal(e.revision,k+1);
        assert.equal(e.status,k<3?'pending':k===3?'working':'closed');
        assert.deepEqual(ref(e.source),targets[Math.min(k,2)]);
      }
      rows.push({id,rows:events,keys});
      if(control){
        assert.ok(result);
        const {when,remaining,now,copy}=result;
        const depth=copy.counts.events-5*(total-1);
        assert.ok(depth===control.before||depth===control.after);
        const reviewed=await inspect(root,copy,rows,depth);
        when.verified=now();
        await put({n,...control,remaining,when,depth,counts:copy.counts,reviewed,
          saved:result.answer.status,replay,retries:m.stats.busy-busy});
        busy=m.stats.busy;
      }
    }
    const totals=(await Promise.all(pair.map(server=>m.call(server,prefix+'/stats')))).map(v=>v.data.totals);
    assert.deepEqual(totals[0],totals[1]);
    const {tasks,reads,requests,busy:blocked}=m.stats;
    await put({kind:'end',tasks,reads,requests,busy:blocked,...totals[0]});
    const bytes=trace.join('');reviewRows(bytes,stamp,mode);return bytes;
  }finally{
    const stopped=await Promise.allSettled(pair.map(s=>s.stop()));
    await rm(root,{recursive:true,force:true});
    assert.ok(stopped.every(x=>x.status==='fulfilled'));
  }
}
