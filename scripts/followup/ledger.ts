import {DatabaseSync} from 'node:sqlite';
import {closeSync,lstatSync,mkdirSync,openSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {digestOf} from '../../src/runtime/requests.ts';
import {type Entry,type Command,type Source,type Ref,Problem,nextStatus} from './model.ts';

const application=0x39393846;
const limits={items:500,revisions:200};
type Receipt={id:string;revision:number;replayed:boolean};
function failStorage(e:unknown):never{
  if(e instanceof Problem)throw e;
  const code=(e as {errcode?:number})?.errcode??0;
  if([5,6].includes(code&255))throw new Problem(503,'LEDGER_BUSY');
  throw new Problem(503,'STORAGE_UNAVAILABLE');
}
function storage(folder:string){
  let db:DatabaseSync|undefined;
  try{
    try{mkdirSync(folder,{mode:0o700})}
    catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
    const dir=lstatSync(folder);
    if(!dir.isDirectory()||dir.mode&0o077)throw Error();
    const path=join(folder,'followup.sqlite');
    try{closeSync(openSync(path,'wx',0o600))}
    catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
    for(const suffix of ['','-journal','-wal','-shm']){
      const f=lstatSync(path+suffix,{throwIfNoEntry:false});
      if(f&&(!f.isFile()||f.nlink!==1||f.mode&0o077))throw Error();
    }
    db=new DatabaseSync(path);
    // Even the synchronous setting can need a schema read. Wait before any access.
    db.exec('PRAGMA busy_timeout=2000; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    const id=db.prepare('PRAGMA application_id').get()!.application_id;
    const rev=db.prepare('PRAGMA user_version').get()!.user_version;
    if(id===0&&rev===0&&!db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()){
      db.exec(`CREATE TABLE events(
        seq INTEGER PRIMARY KEY, item TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>=1),
        command_key TEXT NOT NULL UNIQUE, intent TEXT NOT NULL, source_version TEXT UNIQUE,
        entry TEXT NOT NULL CHECK(json_valid(entry)), UNIQUE(item,revision)
      ) STRICT;
      PRAGMA application_id=${application}; PRAGMA user_version=1;`);
    }else if(id!==application||rev!==1)throw Error();
    db.prepare('SELECT seq,item,revision,command_key,intent,source_version,entry FROM events LIMIT 0').all();
    db.exec('COMMIT; PRAGMA busy_timeout=25');
    return db;
  }catch(e){db?.close();failStorage(e)}
}

function follows(next:Source,last:Source){
  return next.parentVersion===last.inputVersion&&next.storeId===last.storeId&&next.skuId===last.skuId&&
    next.synthetic===last.synthetic&&isDeepStrictEqual(next.anomalyWindow,last.anomalyWindow)&&
    isDeepStrictEqual(next.baselineWindow,last.baselineWindow);
}

// One committed row contains the command receipt, source binding (when new),
// and immutable observation of the business state at this revision.
export function openLedger(folder:string){
  const db=storage(folder);
  const session={since:new Date().toISOString(),written:0,replayed:0,duplicates:0,conflicts:0,stale:0,busy:0,errors:0};
  const byKey=db.prepare('SELECT item,revision,intent FROM events WHERE command_key=?');
  const bySource=db.prepare('SELECT item FROM events WHERE source_version=?');
  const last=db.prepare('SELECT entry FROM events WHERE item=? ORDER BY revision DESC LIMIT 1');
  const history=db.prepare('SELECT entry FROM events WHERE item=? ORDER BY revision');
  const latest='SELECT entry FROM events WHERE seq IN (SELECT MAX(seq) FROM events GROUP BY item) ORDER BY seq DESC';
  const all=db.prepare(latest);
  const totals=db.prepare(`SELECT COUNT(*) AS items, (SELECT COUNT(*) FROM events) AS events,
    COUNT(*) FILTER(WHERE json_extract(entry,'$.status')='closed') AS closed FROM (${latest})`);
  const insert=db.prepare('INSERT INTO events(item,revision,command_key,intent,source_version,entry) VALUES(?,?,?,?,?,?)');
  function guard<T>(fn:()=>T):T{
    try{return fn()}catch(error){
      try{failStorage(error)}
      catch(e){
        const code=(e as Problem).code;
        if(code==='LEDGER_BUSY')session.busy++;
        else if(code==='STORAGE_UNAVAILABLE')session.errors++;
        else if(code==='STALE_EDIT')session.stale++;
        else if(code==='ALREADY_REGISTERED'||code==='PARENT_REGISTERED')session.duplicates++;
        else if((e as Problem).status===409)session.conflicts++;
        throw e;
      }
    }
  }
  const decode=(row:{entry?:unknown}):Entry=>JSON.parse(String(row.entry));
  const binding=(v:string)=>(bySource.get(v)?.item as string|undefined)??null;
  function receipt(key:string,intent?:string):Receipt|null{
    const row=byKey.get(key);
    if(!row)return null;
    if(intent!==undefined&&row.intent!==intent)throw new Problem(409,'KEY_CONFLICT');
    return {id:String(row.item),revision:Number(row.revision),replayed:true};
  }
  function apply(cmd:Command,resolve:(ref:Ref)=>Source):Receipt{
    const {key,...normalized}=cmd;
    const intent=digestOf(normalized);
    const ack=receipt(key,intent);
    if(ack)return ack;
    const {action,ref,owner,due,note}=cmd;
    const prior=cmd.id?last.get(cmd.id):null;
    const previous=prior?decode(prior):null;
    if(cmd.id&&!previous)throw new Problem(404,'ITEM_GONE');
    if(previous&&cmd.expected!==previous.revision)throw new Problem(412,'STALE_EDIT',previous.id);
    const status=action==='create'?'pending':nextStatus(previous!.status,action);
    const revision=(previous?.revision??0)+1;
    if(revision>limits.revisions)throw new Problem(409,'REVISION_LIMIT');
    const source=ref?resolve(ref):previous!.source;
    if(ref){
      if(source.inputVersion!==ref.inputVersion||source.runId!==ref.runId)throw new Problem(409,'SOURCE_MISMATCH');
      const existing=binding(ref.inputVersion);
      if(existing)throw new Problem(409,'ALREADY_REGISTERED',existing);
      if(previous&&!follows(source,previous.source))throw new Problem(409,'NOT_SUCCESSOR');
      const parent=source.parentVersion&&binding(source.parentVersion);
      if(!previous&&parent)throw new Problem(409,'PARENT_REGISTERED',parent);
    }
    if(!previous&&Number(totals.get()!.items)>=limits.items)throw new Problem(409,'ITEM_LIMIT');
    const id=previous?.id??randomUUID();
    const entry:Entry={id,revision,action,at:new Date().toISOString(),status,source,owner,due,note};
    insert.run(id,revision,key,intent,ref?.inputVersion??null,JSON.stringify(entry));
    return {id,revision,replayed:false};
  }
  function save(cmd:Command,resolve:(ref:Ref)=>Source){
    return guard(()=>{
      db.exec('BEGIN IMMEDIATE');
      try{
        const ack=apply(cmd,resolve);
        db.exec('COMMIT');
        if(ack.replayed)session.replayed++;else session.written++;
        return ack;
      }catch(e){
        if(db.isTransaction)db.exec('ROLLBACK');
        throw e;
      }
    });
  }
  return {
    save,close:()=>db.close(),
    list:()=>guard(()=>all.all().map(decode)),
    history:(id:string)=>guard(()=>history.all(id).map(decode)),
    binding:(value:string)=>guard(()=>binding(value)),
    find:(key:string)=>guard(()=>receipt(key)),
    metrics:()=>guard(()=>({limits:{...limits},session:{...session},totals:{...totals.get()}}))
  };
}
