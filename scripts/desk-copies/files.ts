import {DatabaseSync,backup} from 'node:sqlite';
import {constants,createReadStream} from 'node:fs';
import {lstat,mkdir,readdir,readFile,open,rename,copyFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {openLedger} from '../followup/ledger.ts';
import {exact,itemId,version} from '../followup/model.ts';
import {audit,checkSchema,type Counts} from './audit.ts';

const main='followup.sqlite',marker='manifest.json',format='998-followup/1';
export type Reason='NO_LEDGER'|'NO_COPY'|'PROTECTION'|'INVALID_COPY'|'BUSY'|'STORAGE'|'USAGE';
export class CopyProblem extends Error{
  code:Reason;
  constructor(code:Reason){super(code);this.code=code}
}
function fail(code:Reason):never{throw new CopyProblem(code)}
function problem(e:unknown):never{
  if(e instanceof CopyProblem)throw e;
  const {code,errcode}=e as {code?:string,errcode?:number};
  if([5,6].includes((errcode??0)&255)||code==='LEDGER_BUSY')fail('BUSY');
  if(['EPERM','EACCES','ELOOP','ENOTDIR'].includes(code??''))fail('PROTECTION');
  if(['ERR_ASSERTION','INVALID_FORM','INVALID_TRANSITION','ERR_SQLITE_ERROR'].includes(code??'')||
     e instanceof SyntaxError||e instanceof RangeError)fail('INVALID_COPY');
  fail('STORAGE');
}
type Family='copies'|'recovery';
export function location(root:string,kind:Family,id:string){
  if(!itemId(id)||!['copies','recovery'].includes(kind))fail('USAGE');
  return join(root,'data/local',kind,id);
}

async function privateNode(path:string,kind:'file'|'dir'|'parent',missing?:Reason){
  const s=await lstat(path).catch(e=>{
    if(e.code==='ENOENT'&&missing)fail(missing);
    throw e;
  });
  if(kind==='parent'){
    if(!s.isDirectory())fail('PROTECTION');
  }else if(s.mode&0o077||process.geteuid&&s.uid!==process.geteuid()||
      (kind==='dir'?!s.isDirectory():!s.isFile()||s.nlink!==1))fail('PROTECTION');
  return s;
}
async function parent(root:string,missing:Reason){
  const base=join(root,'data'),local=join(base,'local');
  await privateNode(base,'parent',missing);await privateNode(local,'parent',missing);
  return local;
}
async function newFamily(base:string,kind:Family){
  const p=join(base,kind);
  await mkdir(p,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e});
  await privateNode(p,'dir');
}
async function create(root:string,kind:Family){
  await newFamily(await parent(root,'STORAGE'),kind);
  const id=randomUUID(),dir=location(root,kind,id);
  await mkdir(dir,{mode:0o700});return {id,dir};
}
async function withDatabase<T>(path:string,fn:(db:DatabaseSync)=>T|Promise<T>){
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    db.exec('PRAGMA busy_timeout=300; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    return await fn(db);
  }finally{db.close()}
}
async function fingerprint(path:string){
  const s=await privateNode(path,'file','NO_COPY');
  const sha=createHash('sha256');let bytes=0;
  for await(const block of createReadStream(path)){sha.update(block);bytes+=block.length}
  if(!bytes||bytes!==s.size)fail('INVALID_COPY');
  return {bytes,sha256:sha.digest('hex')};
}
async function finish(dir:string,file:string,body:object){
  const path=join(dir,'.unfinished');
  const handle=await open(path,'wx',0o600);
  try{await handle.writeFile(JSON.stringify(body)+'\n');await handle.sync()}finally{await handle.close()}
  await rename(path,join(dir,file));
}
async function flush(file:string){
  const handle=await open(file,'r+');
  try{await handle.sync()}finally{await handle.close()}
}
async function contents(dir:string,want:string[]){
  if(!isDeepStrictEqual((await readdir(dir)).sort(),want.sort()))fail('INVALID_COPY');
}

export type Manifest={format:string;id:string;at:string;bytes:number;sha256:string;counts:Counts};
type PageObserver=(stage:'begin'|'part'|'copied',remaining:number)=>void;
export async function makeCopy(root:string,observe?:PageObserver):Promise<Manifest>{
  let work:string|undefined;
  try{
    const source=join(await parent(root,'NO_LEDGER'),'followup');
    await privateNode(source,'dir','NO_LEDGER');
    const live=join(source,main);
    await privateNode(live,'file','NO_LEDGER');
    for(const suffix of ['-journal','-wal','-shm']){
      await privateNode(live+suffix,'file').catch(e=>{if(e.code!=='ENOENT')throw e});
    }
    const {dir,id}=await create(root,'copies');work=dir;
    const target=join(dir,main);
    await (await open(target,'wx',0o600)).close();
    await withDatabase(live,async db=>{
      checkSchema(db);
      observe?.('begin',0);
      await backup(db,target,{rate:64,progress:({remainingPages})=>{
        if(remainingPages>0)observe?.('part',remainingPages);
      }});
      observe?.('copied',0);
    });
    await flush(target);
    await contents(dir,[main]);
    const counts=await withDatabase(target,db=>audit(db));
    const result={format,id,at:new Date().toISOString(),...await fingerprint(target),counts};
    await finish(dir,marker,result);
    return result;
  }catch(e){
    if(work)await rm(work,{recursive:true,force:true}).catch(()=>{});
    problem(e);
  }
}

export async function verifyCopy(root:string,id:string):Promise<Manifest>{
  try{
    const dir=location(root,'copies',id),path=join(dir,main);
    const local=await parent(root,'NO_COPY');
    await privateNode(join(local,'copies'),'dir','NO_COPY');
    await privateNode(dir,'dir','NO_COPY');
    const file=join(dir,marker);
    const st=await privateNode(file,'file','NO_COPY');
    if(st.size>4096)fail('INVALID_COPY');
    await contents(dir,[main,marker]);
    const original=await readFile(file,'utf8');
    const record=JSON.parse(original) as Manifest;
    if(!exact(record,['format','id','at','bytes','sha256','counts'])||record.id!==id||record.format!==format||
      !version(record.sha256)||new Date(record.at).toISOString()!==record.at||
      original!==JSON.stringify(record)+'\n')fail('INVALID_COPY');
    const meta=await fingerprint(path);
    if(meta.bytes!==record.bytes||meta.sha256!==record.sha256)fail('INVALID_COPY');
    const counts=await withDatabase(path,db=>audit(db));
    if(!isDeepStrictEqual(counts,record.counts))fail('INVALID_COPY');
    return record;
  }catch(e){problem(e)}
}

export async function recoverCopy(root:string,original:string){
  let work:string|undefined;
  try{
    const record=await verifyCopy(root,original);
    const {dir,id}=await create(root,'recovery');work=dir;
    const folder=join(dir,'data/local/followup'),target=join(folder,main);
    await mkdir(folder,{recursive:true,mode:0o700});
    await copyFile(join(location(root,'copies',original),main),target,constants.COPYFILE_EXCL);
    await flush(target);
    const check=await fingerprint(target);
    if(check.bytes!==record.bytes||check.sha256!==record.sha256)fail('INVALID_COPY');
    const ledger=openLedger(folder);
    try{
      const counts=await withDatabase(target,db=>audit(db,ledger));
      if(!isDeepStrictEqual(counts,record.counts))fail('INVALID_COPY');
    }finally{ledger.close()}
    if(!isDeepStrictEqual(check,await fingerprint(target)))fail('INVALID_COPY');
    const result={id,original,at:new Date().toISOString(),...check,counts:record.counts};
    await finish(dir,'verified.json',result);
    return result;
  }catch(e){
    if(work)await rm(work,{recursive:true,force:true}).catch(()=>{});
    problem(e);
  }
}
