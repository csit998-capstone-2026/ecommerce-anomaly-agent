import type {DatabaseSync} from 'node:sqlite';
import {connectLedger,type OpenFile} from './connection.ts';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {digestOf} from '../../src/runtime/requests.ts';
import {type Entry,type Command,type Source,type Ref,Problem,nextStatus} from './model.ts';

const limits={items:500,revisions:200};
type Receipt={id:string;revision:number;replayed:boolean};
type Back=(child:Source)=>Source|null;
type Preview={source:Source;existingId:string|null;parentId:string|null;via?:Source[];relatedId?:string};
function follows(next:Source,last:Source){
  return next.parentVersion===last.inputVersion&&next.storeId===last.storeId&&next.skuId===last.skuId&&
    next.synthetic===last.synthetic&&isDeepStrictEqual(next.anomalyWindow,last.anomalyWindow)&&
    isDeepStrictEqual(next.baselineWindow,last.baselineWindow);
}

// One committed row contains the command receipt, source binding (when new),
// and immutable observation of the business state at this revision.
function prepare(db:DatabaseSync){
  const byKey=db.prepare('SELECT item,revision,intent FROM events WHERE command_key=?');
  const registrations=db.prepare('SELECT entry FROM events WHERE revision=1');
  const bySource=db.prepare('SELECT item FROM events WHERE source_version=?');
  const last=db.prepare('SELECT entry FROM events WHERE item=? ORDER BY revision DESC LIMIT 1');
  const history=db.prepare('SELECT entry FROM events WHERE item=? ORDER BY revision');
  const latest='SELECT entry FROM events WHERE seq IN (SELECT MAX(seq) FROM events GROUP BY item) ORDER BY seq DESC';
  const all=db.prepare(latest);
  const totals=db.prepare(`SELECT COUNT(*) AS items, (SELECT COUNT(*) FROM events) AS events,
    COUNT(*) FILTER(WHERE json_extract(entry,'$.status')='closed') AS closed FROM (${latest})`);
  const insert=db.prepare('INSERT INTO events(item,revision,command_key,intent,source_version,entry) VALUES(?,?,?,?,?,?)');
  const decode=(row:{entry?:unknown}):Entry=>JSON.parse(String(row.entry));
  const binding=(v:string)=>(bySource.get(v)?.item as string|undefined)??null;
  // Use the same resolution, on a single database snapshot, for a preview and again inside a write.
  function pathFor(source:Source,prior?:Back):Preview{
    const existingId=binding(source.inputVersion);
    if(existingId)return {source,existingId,parentId:null};
    const versions=new Set([source.inputVersion]);
    const via:Source[]=[];
    let current=source;
    while(current.parentVersion){
      const v=current.parentVersion;
      if(versions.has(v))throw new Problem(409,'NOT_SUCCESSOR');
      versions.add(v);
      const parentId=binding(v);
      if(parentId)return {source,existingId:null,parentId,...via.length&&{via:via.reverse()}};
      const parent=prior?.(current);
      if(!parent)break;
      if(!follows(current,parent))throw new Problem(409,'NOT_SUCCESSOR');
      if(via.length>=19)throw new Problem(409,'MISSING_LINK');
      via.push(parent);current=parent;
    }
    // First registration may have started with a revised report. Its predecessors are
    // reserved to prevent creating a second item, without claiming those were reviewed.
    for(const row of registrations.all()){
      const registered=decode(row);
      const s=registered.source;
      if((s.parentVersion&&versions.has(s.parentVersion))||s.priorVersions?.some(v=>versions.has(v)))
        return {source,existingId:null,parentId:null,relatedId:registered.id};
    }
    const first=versions.size>2?{...source,priorVersions:[...versions].slice(2)}:source;
    return {source:first,existingId:null,parentId:null};
  }
  function receipt(key:string,intent?:string):Receipt|null{
    const row=byKey.get(key);
    if(!row)return null;
    if(intent!==undefined&&row.intent!==intent)throw new Problem(409,'KEY_CONFLICT');
    return {id:String(row.item),revision:Number(row.revision),replayed:true};
  }
  function apply(cmd:Command,resolve:(ref:Ref)=>Source,back?:Back):Receipt{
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
    const steps=1+(cmd.via?.length??0);
    const base=previous?.revision??0;
    if(base+steps>limits.revisions)throw new Problem(409,'REVISION_LIMIT');
    const sources:Source[]=[];
    if(ref){
      const raw=resolve(ref);
      if(raw.inputVersion!==ref.inputVersion||raw.runId!==ref.runId)throw new Problem(409,'SOURCE_MISMATCH');
      const view=pathFor(raw,back);
      if(view.existingId)throw new Problem(409,'ALREADY_REGISTERED',view.existingId);
      if(view.relatedId)throw new Problem(409,'RELATED_REGISTRATION',view.relatedId);
      if(!previous&&view.parentId)throw new Problem(409,'PARENT_REGISTERED',view.parentId);
      const via=view.via??[];
      if(previous&&(!follows(via[0]??view.source,previous.source)||previous.id!==view.parentId))
        throw new Problem(409,'NOT_SUCCESSOR');
      if(!isDeepStrictEqual(via.map(({runId,inputVersion})=>({runId,inputVersion})),cmd.via??[]))
        throw new Problem(409,'PATH_CHANGED');
      sources.push(...via,view.source);
    }else sources.push(previous!.source);
    if(!previous&&Number(totals.get()!.items)>=limits.items)throw new Problem(409,'ITEM_LIMIT');
    const id=previous?.id??randomUUID();
    const at=new Date().toISOString();
    for(const [i,source] of sources.entries()){
      const revision=base+i+1,final=i===steps-1;
      const entry:Entry={id,revision,action,at,status,source,owner,due,
        note:final?note:'随本次补查一并关联的中间报告。'};
      // Intermediate keys are outside the hex digest namespace used by public receipts.
      insert.run(id,revision,final?key:'via/'+key+'/'+i,intent,ref?source.inputVersion:null,JSON.stringify(entry));
    }
    return {id,revision:base+steps,replayed:false};
  }
  return {
    apply,preview:pathFor,binding,find:receipt,
    list:()=>all.all().map(decode),
    history:(id:string)=>history.all(id).map(decode),
    totals:()=>({...totals.get()})
  };
}

export function openLedger(folder:string,make?:OpenFile){
  const connection=connectLedger(folder,prepare,make);
  const session={since:new Date().toISOString(),written:0,batches:0,batchReports:0,replayed:0,
    duplicates:0,conflicts:0,stale:0,busy:0,errors:0};
  function guard<T>(fn:(views:ReturnType<typeof prepare>)=>T,write=false):T{
    try{return connection.run(write,fn)}
    catch(e){
      const code=(e as Problem).code;
      if(code==='LEDGER_BUSY')session.busy++;
      else if(code==='STORAGE_UNAVAILABLE'||code==='LEDGER_CHANGED')session.errors++;
      else if(code==='STALE_EDIT')session.stale++;
      else if(code==='ALREADY_REGISTERED'||code==='PARENT_REGISTERED'||code==='RELATED_REGISTRATION')session.duplicates++;
      else if((e as Problem).status===409)session.conflicts++;
      throw e;
    }
  }
  function save(cmd:Command,resolve:(ref:Ref)=>Source,back?:Back){
    const ack=guard(v=>v.apply(cmd,resolve,back),true);
    if(ack.replayed)session.replayed++;
    else{
      session.written++;
      if(cmd.via){session.batches++;session.batchReports+=cmd.via.length+1}
    }
    return ack;
  }
  return {
    save,close:connection.close,
    preview:(source:Source,prior?:Back)=>guard(v=>v.preview(source,prior)),
    list:()=>guard(v=>v.list()),
    history:(id:string)=>guard(v=>v.history(id)),
    binding:(value:string)=>guard(v=>v.binding(value)),
    find:(key:string)=>guard(v=>v.find(key)),
    metrics:()=>{
      const totals=guard(v=>v.totals());
      return {limits:{...limits},session:{...session,...connection.counts},totals};
    }
  };
}
