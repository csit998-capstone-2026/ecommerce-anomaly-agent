import assert from 'node:assert/strict';
import {isDeepStrictEqual as equal} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {copyFile,lstat,mkdir,mkdtemp,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {prefix,items,meter,packet,ref,start,idempotent,type Server} from '../desk-study/client.ts';
import {line} from '../desk-study/review.ts';
import {keyDigest,sourceOf} from '../followup/model.ts';
import {checkEndpoints,rotation,schedule,type Mode} from './inspect.ts';

export async function validateRoot(mode:Mode,volume?:string){
  schedule(mode);
  if(mode==='trial'){assert.equal(volume,undefined);return}
  assert.ok(volume,'Existing distinct volume required');
  const [a,b]=await Promise.all([tmpdir(),volume].map(p=>lstat(p,{bigint:true})));
  assert.ok(b!.isDirectory()&&a!.dev!==b!.dev,'Provide an existing directory on a distinct storage device');
}
async function mark(name:string,file=false){
  const s=await lstat(name,{bigint:true});
  if(file?!s.isFile()||s.nlink!==1n:!s.isDirectory())return 'changed';
  return [s.dev,s.ino,s.uid,s.birthtimeNs].join('/');
}
async function temporary(parent:string){
  const root=await mkdtemp(join(parent,'csit998-reads-'));
  const original=await mark(root);
  assert.notEqual(original,'changed');
  const folder=join(root,'data','local','followup'),aside=join(root,'apart');
  const db='followup.sqlite',file=join(folder,db);
  let dir:string,identity:string;
  const pin=async()=>{
    dir=await mark(folder);identity=await mark(file,true);
    assert.notEqual(dir,'changed');assert.notEqual(identity,'changed');
  };
  const path=async()=>{
    try{
      return await mark(root)===original&&await mark(folder)===dir&&await mark(file,true)===identity?'same':'changed';
    }catch{return 'missing'}
  };
  const move=async(n:number)=>{
    if(!n)return;
    assert.equal(await mark(root),original);
    if(n===1){
      assert.equal(await path(),'same');
      await rename(folder,aside);
    }else if(n===2){
      assert.equal(await mark(aside),dir);
      await mkdir(folder,{mode:0o700});
      await copyFile(join(aside,db),file,constants.COPYFILE_EXCL);
    }else{
      assert.equal(n,3);assert.equal(await mark(aside),dir);
      await rename(folder,join(root,'copy'));
      await rename(aside,folder);
    }
  };
  const clean=async()=>{
    try{
      if(await mark(root)!==original)return false;
      await rm(root,{recursive:true,force:true});return true;
    }catch{return false}
  };
  return {root,file,path,pin,clean,move};
}
async function seed(service:Server,current:boolean){
  const http=meter();
  const job=await http.diagnose(service,await packet(),1);
  const rawKey=randomUUID(),key=keyDigest(rawKey);
  const form={owner:'模拟',due:null,note:'核对售价',...ref(job)};
  const {data:{id,revision,replayed}}=await http.send(service,{path:prefix,key:rawKey,body:form},201);
  assert.equal(revision,1);assert.equal(replayed,false);
  const {data:{history}}=await http.call(service,items(id));
  const {data:{session}}=await http.call(service,prefix+'/stats');
  assert.deepEqual(history,[{id,revision:1,action:'create',at:history[0]?.at,status:'pending',source:sourceOf(job,ref(job)),
    owner:form.owner,due:null,note:form.note}]);
  assert.equal(session.written,1);assert.equal(http.stats.busy,0);
  assert.equal(new Date(session.since).toISOString(),session.since);
  return {rawKey,target:{id,runId:job.runId,report:job.report,key,history,current,since:session.since}};
}
type Case=Awaited<ReturnType<typeof seed>>;
type Disk=Awaited<ReturnType<typeof temporary>>;
async function checkDisk(disk:Disk,{target:t}:Case){
  const path=await disk.path();
  if(path!=='same')return path;
  try{
    const db=new DatabaseSync(disk.file,{readOnly:true});
    try{
      const rows=db.prepare('SELECT seq,item,revision,command_key,source_version,entry FROM events LIMIT 2').all();
      const r=rows[0];
      if(rows.length!==1||r?.seq!==1||r.item!==t.id||r.revision!==1||
        r.command_key!==t.key||r.source_version!==t.history[0].source.inputVersion||
        !equal(JSON.parse(String(r.entry)),t.history[0]))return 'different';
      return await disk.path();
    }finally{db.close()}
  }catch{return 'unreadable'}
}
async function checkHttp(server:Server,{rawKey,target}:Case){
  const replies=[];
  for(const path of ['/api/runs/'+target.runId,prefix+'/stats',prefix,items(target.id),prefix+'/receipt']){
    const receipt=path.endsWith('/receipt');
    try{
      const result=await fetch(server.base+path,{signal:AbortSignal.timeout(5000),redirect:'error',
        headers:{'X-Followup':'1',...receipt&&{...idempotent(rawKey),'Content-Type':'application/json'}},
        ...receipt&&{method:'POST',body:'{}'}});
      const data=await result.json().catch(()=>null);
      replies.push({status:result.status,data,key:result.headers.get('X-Followup-Key')});
    }catch{replies.push(null)}
  }
  return checkEndpoints(target,replies);
}
type Sink=(s:string)=>Promise<void>;
export async function collect(mode:Mode,stamp:string,write:Sink,legacy:typeof start,volume?:string){
  await validateRoot(mode,volume);
  const {rounds,pause,count}=schedule(mode);
  const disks:Disk[]=[],services:Server[]=[],cases:Case[]=[];
  let prev='0'.repeat(64),complete=false;
  const put=async(e:object)=>{
    const piece=line(e,prev);await write(piece);prev=JSON.parse(piece).digest;
  };
  try{
    for(let i=0;i<count;i++){
      const disk=await temporary(i<2?tmpdir():volume!);disks.push(disk);
      await mkdir(join(disk.root,'data'));
      const service=await (i%2?start:legacy)(disk.root);
      services.push(service);cases.push(await seed(service,!!(i%2)));await disk.pin();
    }
    for(const ids of [services.map(v=>v.base),cases.map(c=>c.target.runId),cases.map(c=>c.target.id),cases.map(c=>c.rawKey)])
      assert.equal(new Set(ids).size,count);
    const epoch=Date.now(),origin=performance.now();
    const time=()=>Math.floor(performance.now()-origin);
    await put({kind:'header',mode,stamp,when:new Date(epoch).toISOString(),separate:mode==='watch'});
    let due=0;
    try{
      for(let n=0;n<rounds;n++){
        while(time()<due)await delay(Math.max(1,due-time()));
        if(mode==='trial')for(const disk of disks)await disk.move(n);
        const start=time(),wall=Date.now()-epoch;
        due=start+pause;
        const blocks=[];
        for(const i of rotation(count,n)){
          const begin=time(),path=await disks[i]!.path();
          const result=await checkHttp(services[i]!,cases[i]!);
          blocks.push({i,path,...result,ms:time()-begin});
        }
        await put({kind:'row',n,start,wall,ms:time()-start,blocks});
      }
      complete=true;
    }catch(e){await put({kind:'failed'});throw e}
  }finally{
    const stopped=await Promise.all(services.map(s=>s.stop().then(()=>true,()=>false)));
    const items=[];
    for(const [i,disk] of disks.entries()){
      const final=complete?await checkDisk(disk,cases[i]!):null;
      const clean=await disk.clean();
      items.push({disk:final,clean,stopped:stopped[i]});
    }
    if(complete)await put({kind:'footer',items});
  }
}
