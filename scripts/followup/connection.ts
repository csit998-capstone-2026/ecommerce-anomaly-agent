import {DatabaseSync} from 'node:sqlite';
import {closeSync,lstatSync,mkdirSync,openSync,type BigIntStats} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {digestOf} from '../../src/runtime/requests.ts';
import {Problem} from './model.ts';

const application=0x39393846;
const schema=`CREATE TABLE events(
  seq INTEGER PRIMARY KEY, item TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>=1),
  command_key TEXT NOT NULL UNIQUE, intent TEXT NOT NULL, source_version TEXT UNIQUE,
  entry TEXT NOT NULL CHECK(json_valid(entry)), UNIQUE(item,revision)
) STRICT`;
const normalized=(sql:unknown)=>String(sql).replace(/\s+/g,' ').trim();
const changed=()=>new Problem(503,'LEDGER_CHANGED');
const offline=()=>new Problem(503,'STORAGE_UNAVAILABLE');
const id=(s:BigIntStats)=>[s.dev,s.ino,s.birthtimeNs,s.uid].join('/');
export type OpenFile=(uri:string)=>DatabaseSync;
type Point={seq:number;digest:string};
function problem(e:unknown){
  if(e instanceof Problem)return e;
  const code=(e as {errcode?:number})?.errcode??0;
  return [5,6].includes(code&255)?new Problem(503,'LEDGER_BUSY'):offline();
}
function close(db?:DatabaseSync){
  try{if(db?.isOpen)db.close()}catch{/* Already revoked. Do not reuse this connection. */}
}

function medium(directory:string,counts:{journalChecks:number}){
  const folder=resolve(directory),file=join(folder,'followup.sqlite');
  const dirId=()=>{
    const d=lstatSync(folder,{bigint:true});
    if(!d.isDirectory()||(d.mode&0o077n))throw changed();
    return id(d);
  };
  // Creation is confined to explicit startup. Even here SQLite opens only an
  // existing private file, in case the directory vanishes between system calls.
  try{mkdirSync(folder,{mode:0o700})}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
  const dir=dirId();
  try{closeSync(openSync(file,'wx',0o600))}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
  const mark=id(lstatSync(file,{bigint:true}));
  function check(){
    try{
      if(dirId()!==dir)throw changed();
      for(const postfix of ['','-journal','-wal','-shm']){
        for(let attempt=0;;attempt++){
          const f=lstatSync(file+postfix,{bigint:true,throwIfNoEntry:false});
          if(!f){if(!postfix)throw offline();break}
          if(!f.isFile()||(f.mode&0o077n))throw changed();
          // A concurrent SQLite COMMIT can unlink a sidecar during lstat.
          // Re-check that name once, never the database or the transaction.
          if(postfix&&f.nlink===0n){
            if(attempt)throw new Problem(503,'LEDGER_BUSY');
            counts.journalChecks++;continue;
          }
          if(f.nlink!==1n||(!postfix&&id(f)!==mark))throw changed();
          break;
        }
      }
    }catch(e){throw problem(e)}
  }
  return {check,uri:pathToFileURL(file).href+'?mode=rw'};
}

function markers(db:DatabaseSync){
  const app=db.prepare('PRAGMA application_id');
  const version=db.prepare('PRAGMA user_version');
  const tail=db.prepare('SELECT * FROM events ORDER BY seq DESC LIMIT 1');
  const anchor=db.prepare('SELECT * FROM events WHERE seq=?');
  return {
    verify(point:Point|null){
      if(app.get()!.application_id!==application||version.get()!.user_version!==1)throw changed();
      if(!point)return;
      const row=anchor.get(point.seq);
      if(!row||digestOf(row)!==point.digest)throw changed();
    },
    latest():Point|null{
      const row=tail.get();
      return row?{seq:Number(row.seq),digest:digestOf(row)}:null;
    }
  };
}
function structure(db:DatabaseSync,initial:boolean){
  const app=db.prepare('PRAGMA application_id').get()!.application_id;
  const rev=db.prepare('PRAGMA user_version').get()!.user_version;
  if(initial&&app===0&&rev===0&&!db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()){
    db.exec(schema+'; PRAGMA application_id='+application+'; PRAGMA user_version=1;');
  }else if(app!==application||rev!==1)throw changed();
  // Successful events are insert-only and use consecutive SQLite ROWIDs.
  // Check on open, not by rescanning the whole log for every ordinary read.
  const extent=db.prepare('SELECT min(seq) AS lo,max(seq) AS hi,COUNT(*) AS n FROM events').get()!;
  if(extent.n!==0&&(extent.lo!==1||extent.hi!==extent.n))throw changed();
  const layout=db.prepare('SELECT sql FROM sqlite_schema WHERE type=? AND name=?').get('table','events');
  if(normalized(layout?.sql)!==normalized(schema))throw changed();
}

// No background jobs and no connection sharing across requests in flight.
// Each callback and its observation of the last event share one SQLite transaction.
export function connectLedger<T>(folder:string,prepare:(db:DatabaseSync)=>T,
    make:OpenFile=uri=>new DatabaseSync(uri)){
  const counts={reopened:0,retriedReads:0,uncertain:0,journalChecks:0};
  let stopped=false,point:Point|null=null;
  let file:ReturnType<typeof medium>;
  function open(initial:boolean){
    file.check();
    const db=make(file.uri);
    try{
      db.exec('PRAGMA busy_timeout='+(initial?2000:25)+'; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;');
      db.exec(initial?'BEGIN IMMEDIATE':'BEGIN');
      structure(db,initial);
      const index=markers(db);
      index.verify(point);
      const latest=index.latest();
      const views=prepare(db);
      file.check();
      db.exec('COMMIT; PRAGMA busy_timeout=25');
      point=latest;
      if(!initial)counts.reopened++;
      return {db,index,views};
    }catch(e){close(db);throw e}
  }
  let active:ReturnType<typeof open>|undefined;
  try{file=medium(folder,counts);active=open(true)}
  catch(e){const p=problem(e);throw p.code==='LEDGER_CHANGED'?offline():p}
  function drop(){const old=active;active=undefined;close(old?.db)}
  function run<R>(write:boolean,action:(views:T)=>R):R{
    if(stopped)throw offline();
    for(let attempt=0;;attempt++){
      let begun=false,committing=false,ready=false;
      try{
        file.check();
        active??=open(false);
        const {db,index,views}=active;
        ready=true;
        db.exec(write?'BEGIN IMMEDIATE':'BEGIN');begun=true;
        index.verify(point);
        const value=action(views);
        const next=index.latest();
        file.check();
        committing=true;
        db.exec('COMMIT');begun=false;
        point=next;
        if(attempt)counts.retriedReads++;
        return value;
      }catch(e){
        let error=problem(e);
        if(begun){
          try{if(active!.db.isTransaction)active!.db.exec('ROLLBACK')}
          catch{error=offline()}
        }
        if(error.code==='LEDGER_BUSY'||error.status<500)throw error;
        if(write&&committing)counts.uncertain++;
        drop();
        // Never execute a mutation a second time. A lost COMMIT response must
        // be resolved from its receipt, even if the connection can be reopened.
        if(write||attempt||!ready||e instanceof Problem)throw error;
      }
    }
  }
  return {run,counts,close(){stopped=true;drop()}};
}
