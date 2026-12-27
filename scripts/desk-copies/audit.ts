import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {digestOf} from '../../src/runtime/requests.ts';
import {SCHEMA_VERSION} from '../../src/domain/contracts.ts';
import {validateDiagnosisCase} from '../../src/domain/validation.ts';
import {command,itemId,runId,version,exact,nextStatus,type Source,type Entry,type Ref} from '../followup/model.ts';
import type {openLedger} from '../followup/ledger.ts';

type Ledger=ReturnType<typeof openLedger>;
export type Counts={items:number;closed:number;events:number;via:number;receipts:number;versions:number};
const schema=`CREATE TABLE events(
  seq INTEGER PRIMARY KEY, item TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>=1),
  command_key TEXT NOT NULL UNIQUE, intent TEXT NOT NULL, source_version TEXT UNIQUE,
  entry TEXT NOT NULL CHECK(json_valid(entry)), UNIQUE(item,revision)
) STRICT`;
const compact=(s:string)=>s.replace(/\s+/g,' ').trim();
const reference=({runId,inputVersion}:Source)=>({runId,inputVersion});
const cols='seq,item,revision,command_key,intent,source_version,entry';
const fields='id revision action at status source owner due note'.split(' ');

export function checkSchema(db:DatabaseSync){
  assert.equal(db.prepare('PRAGMA application_id').get()?.application_id,0x39393846);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version,1);
  const result=db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY name').all();
  assert.equal(result.length,4);
  const [table,...indexes]=result;
  assert.equal(table?.name,'events');assert.equal(table?.type,'table');
  assert.equal(compact(String(table?.sql)),compact(schema));
  assert.ok(indexes.every((x,i)=>x.type==='index'&&x.sql===null&&x.name==='sqlite_autoindex_events_'+(i+1)));
}
function validSource(s:Source){
  assert.ok(exact(s,['runId','inputVersion','storeId','skuId','baselineWindow','anomalyWindow','synthetic','outcome',
    'cause','changeRatio','parentVersion',...(s?.priorVersions?['priorVersions']:[])]));
  assert.ok(runId(s.runId)&&version(s.inputVersion)&&(s.parentVersion===null||version(s.parentVersion)));
  assert.ok(s.synthetic===null||typeof s.synthetic==='boolean');
  for(const span of [s.baselineWindow,s.anomalyWindow])assert.ok(exact(span,['start','end']));
  validateDiagnosisCase({schemaVersion:SCHEMA_VERSION,caseId:'review',storeId:s.storeId,skuId:s.skuId,
    baselineWindow:s.baselineWindow,anomalyWindow:s.anomalyWindow});
  assert.ok(['normal','incomparable','joint','investigate','uncertain'].includes(s.outcome));
  if(s.outcome==='investigate')assert.ok(s.cause&&['stockout','traffic_decline','conversion_decline','price_or_promotion_change'].includes(s.cause));
  else assert.equal(s.cause,null);
  assert.ok(s.outcome==='incomparable'?s.changeRatio===null:Number.isFinite(s.changeRatio));
  if(s.priorVersions)assert.ok(s.parentVersion&&Array.isArray(s.priorVersions)&&s.priorVersions.length>0&&
    s.priorVersions.length<=19&&s.priorVersions.every(version));
}

function verifyCommand(events:Entry[],intent:string){
  const last=events.at(-1)!;
  const {owner,note,due,action,id,source}=last;
  const previous=last.revision-events.length;
  const via:Ref[]=[];
  for(const entry of events.slice(0,-1)){
    assert.equal(action,'attach');assert.equal(entry.action,action);assert.equal(entry.id,id);
    assert.equal(entry.owner,owner);assert.equal(entry.due,due);assert.equal(entry.at,last.at);
    assert.equal(entry.note,'随本次补查一并关联的中间报告。');
    via.push(reference(entry.source));
  }
  const body={owner,note,due,...(previous?{action}:{}),
    ...(['create','attach'].includes(action)&&reference(source)),...(via.length&&{via})};
  // A real command's UUID is not retained. The intent excludes its digest.
  // Use a valid stand-in only to apply the same form validation as the server.
  const {key,...normalized}=command(body,id,previous?id:null,previous?JSON.stringify(String(previous)):undefined);
  assert.equal(normalized.owner,owner);assert.equal(normalized.note,note);
  assert.equal(digestOf(normalized),intent);
}

export function audit(db:DatabaseSync,ledger?:Ledger):Counts{
  checkSchema(db);
  const integrity=db.prepare('PRAGMA integrity_check').all();
  assert.ok(integrity.length===1&&integrity[0]?.integrity_check==='ok');
  const counts={items:0,events:0,closed:0,via:0,receipts:0,versions:0};
  const last=new Map<string,{source:Source,status:Entry['status'],revision:number}>(),used=new Set<string>();
  let commandKey='',intent='';
  const group:Entry[]=[];
  for(const row of db.prepare('SELECT '+cols+' FROM events ORDER BY seq').iterate()){
    const {item,revision,command_key:key,source_version:binding}=row;
    assert.equal(row.seq,++counts.events);assert.ok(counts.events<=100000);
    const entry=JSON.parse(String(row.entry)) as Entry;
    assert.equal(JSON.stringify(entry),row.entry);assert.ok(exact(entry,fields));
    const {id,source,action,status,at}=entry;
    assert.ok(itemId(id)&&id===item&&entry.revision===revision);
    assert.equal(new Date(at).toISOString(),at);
    const prev=last.get(id);
    assert.equal(entry.revision,(prev?.revision??0)+1);assert.ok(entry.revision<=200);
    if(action==='create'){
      assert.ok(!prev);assert.equal(status,'pending');assert.ok(++counts.items<=500);
    }else{
      assert.ok(prev);assert.equal(status,nextStatus(prev.status,action));
    }
    if(action==='create'||action==='attach'){
      validSource(source);assert.equal(source.inputVersion,binding);
      if(action==='create'){
        const reserved=[source.parentVersion,...source.priorVersions??[]];
        for(const v of reserved)if(v){assert.ok(!used.has(v));used.add(v)}
      }else{
        const before=prev!.source;
        assert.equal(source.parentVersion,before.inputVersion);assert.equal(source.priorVersions,undefined);
        for(const k of ['storeId','skuId','baselineWindow','anomalyWindow','synthetic'] as const)
          assert.deepEqual(source[k],before[k]);
      }
      assert.ok(!used.has(source.inputVersion));used.add(source.inputVersion);counts.versions++;
      if(ledger)assert.equal(ledger.binding(source.inputVersion),id);
    }else{
      assert.equal(binding,null);assert.deepEqual(source,prev!.source);
    }
    last.set(id,{source,status,revision:entry.revision});
    assert.ok(typeof key==='string'&&version(row.intent));
    if(!group.length){commandKey=key.startsWith('via/')?key.split('/')[1]!:key;intent=row.intent}
    assert.equal(row.intent,intent);assert.ok(version(commandKey));
    if(key!==commandKey){
      assert.equal(key,'via/'+commandKey+'/'+group.length);assert.ok(group.length<19);
      group.push(entry);counts.via++;continue;
    }
    group.push(entry);verifyCommand(group,intent);group.length=0;counts.receipts++;
    if(ledger)assert.deepEqual(ledger.find(key),{id,revision,replayed:true});
  }
  assert.equal(group.length,0);
  const entries=Array.from(last.values());counts.closed=entries.filter(x=>x.status==='closed').length;
  if(ledger){
    const overview=ledger.list();
    assert.equal(overview.length,last.size);
    const history=db.prepare('SELECT entry FROM events WHERE item=? ORDER BY revision');
    for(const row of overview){
      const expected=history.all(row.id).map(v=>JSON.parse(String(v.entry)));
      assert.deepEqual(ledger.history(row.id),expected);assert.deepEqual(row,expected.at(-1));
    }
    const {items,events,closed}=counts;
    assert.deepEqual(ledger.metrics().totals,{items,events,closed});
  }
  return counts;
}
