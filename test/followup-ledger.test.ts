import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,readFileSync,statSync,writeFileSync,symlinkSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Problem,command,keyDigest,type Source} from '../scripts/followup/model.ts';
import {openLedger} from '../scripts/followup/ledger.ts';

function sample(label:string,previous:string|null=null):Source{
  return {storeId:'S1',skuId:'K1',runId:'run-'+randomUUID(),inputVersion:label.repeat(64),parentVersion:previous,
    baselineWindow:{start:'2026-10-01',end:'2026-10-07'},anomalyWindow:{start:'2026-10-08',end:'2026-10-14'},
    outcome:'uncertain',cause:null,synthetic:true,changeRatio:-.29};
}
const form={note:'核对访客与库存到货记录',owner:'小周',due:'2026-10-19'};
const bind=({runId,inputVersion}:Source)=>({runId,inputVersion});
const begin=(s:Source,key=randomUUID())=>command({...bind(s),...form},key,null);
const edit=(id:string,revision:number,action:string,ref?:Source)=>command({...form,due:null,action,...(ref&&bind(ref))},randomUUID(),id,'"'+revision+'"');
const fails=(code:string)=>(e:any)=>e instanceof Problem&&e.code===code;
function workspace(t:TestContext){
  const folder=mkdtempSync(join(tmpdir(),'followup-test-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  return {folder,path:join(folder,'followup.sqlite')};
}

test('F04/F08: version-bound exactly one effect across closes, earlier receipt after later edits, private database',t=>{
  const {folder,path}=workspace(t),s=sample('a'),key=randomUUID(),x=begin(s,key);
  const a=openLedger(folder);
  assert.equal(a.find(keyDigest(key)),null);
  assert.throws(()=>a.save(x,()=>{throw new Problem(404,'RUN_GONE')}),fails('RUN_GONE'));
  const ack=a.save(x,()=>s);
  const {id}=ack;
  assert.deepEqual(ack,{id,revision:1,replayed:false});
  assert.equal(a.find(x.key)?.id,id);
  assert.equal(a.list().length,1);
  assert.equal(a.binding(s.inputVersion),id);
  assert.throws(()=>a.save(begin(s),()=>s),fails('ALREADY_REGISTERED'));
  assert.throws(()=>a.save({...x,owner:'另一人'},()=>s),fails('KEY_CONFLICT'));
  assert.throws(()=>a.save(edit(id,1,'finish'),()=>s),fails('INVALID_TRANSITION'));
  assert.equal(a.history(id).length,1);
  a.save(edit(id,1,'start'),()=>assert.fail('unrelated report access'));
  a.close();
  assert.equal(statSync(path).mode&0o077,0);assert.ok(!readFileSync(path).includes(key));
  const b=openLedger(folder);t.after(()=>b.close());
  const replay=b.save(x,()=>assert.fail('lost source should not be requested'));
  assert.deepEqual(replay,{...ack,replayed:true});
  assert.equal(b.list()[0]!.revision,2);
  const old=b.history(id);
  assert.deepEqual(old.map(r=>r.status),['pending','working']);
  assert.equal(old[0]!.due,form.due);
  assert.equal(old[1]!.due,null);
  assert.equal(b.metrics().totals.events,2);
  assert.equal(b.metrics().session.replayed,1);
  assert.equal(b.metrics().session.written,0);
  assert.ok(!/小周|访客|S1|K1|run-|sqlite/.test(JSON.stringify(b.metrics())));
});

test('F05/F06: another connection changes the state, old updates cannot overwrite it, revisions cannot jump',t=>{
  const {folder}=workspace(t),a=openLedger(folder),b=openLedger(folder);
  t.after(()=>{a.close();b.close()});
  const base=sample('a'),next=sample('b',base.inputVersion),later=sample('c',next.inputVersion);
  const {id}=a.save(begin(base),()=>base);
  assert.equal(b.list()[0]!.revision,1);
  assert.throws(()=>b.save(begin(next),()=>next),fails('PARENT_REGISTERED'));
  assert.throws(()=>b.save(edit(id,1,'attach',later),()=>later),fails('NOT_SUCCESSOR'));
  for(const diff of [{skuId:'K2'},{storeId:'S2'},{synthetic:false},{baselineWindow:base.anomalyWindow}]){
    assert.throws(()=>b.save(edit(id,1,'attach',next),()=>({...next,...diff})),fails('NOT_SUCCESSOR'));
  }
  assert.throws(()=>b.save(edit(id,1,'attach',next),()=>later),fails('SOURCE_MISMATCH'));
  const stale=edit(id,1,'note');
  const x=edit(id,1,'attach',next);
  a.save(x,()=>next);
  assert.throws(()=>b.save(stale,()=>base),fails('STALE_EDIT'));
  assert.equal(b.find(stale.key),null);
  assert.equal(b.binding(next.inputVersion),id);
  assert.equal(b.binding(base.inputVersion),id);
  b.save(edit(id,2,'start'),()=>base);
  b.save(edit(id,3,'finish'),()=>base);
  assert.throws(()=>a.save(edit(id,4,'attach',later),()=>later),fails('INVALID_TRANSITION'));
  assert.throws(()=>a.save({...x,expected:4},()=>next),fails('KEY_CONFLICT'));
  a.save(edit(id,4,'reopen'),()=>base);
  b.save(edit(id,5,'attach',later),()=>later);
  assert.deepEqual(a.history(id).map(e=>e.source.inputVersion[0]),['a','b','b','b','b','c']);
  assert.deepEqual(a.metrics().totals,{items:1,events:6,closed:0});
  assert.equal(b.history(id).at(-1)!.status,'working');
  assert.equal(b.metrics().session.stale,1);
  assert.equal(a.list().length,1);
});

test('F09: writer lock has a bounded busy reply and cannot leave a partial receipt',t=>{
  const {folder,path}=workspace(t),ledger=openLedger(folder),lock=new DatabaseSync(path);
  t.after(()=>{lock.close();ledger.close()});
  const s=sample('a'),x=begin(s);
  lock.exec('BEGIN IMMEDIATE');
  assert.throws(()=>ledger.save(x,()=>s),fails('LEDGER_BUSY'));
  lock.exec('ROLLBACK');
  assert.equal(ledger.find(x.key),null);
  assert.equal(ledger.list().length,0);
  assert.equal(ledger.metrics().session.busy,1);
  assert.equal(ledger.save(x,()=>s).revision,1);
  assert.equal(ledger.metrics().session.written,1);
});
test('F08: refuse unrelated, linked and unrecognized database files, preserving original bytes',t=>{
  for(const type of ['other','symlink','hardlink','unknown']){
    const {folder,path}=workspace(t),other=join(folder,'other.sqlite');
    if(type==='unknown'){
      const db=new DatabaseSync(path);db.exec('CREATE TABLE preserve(x INTEGER)');db.close();
    }else{
      const name=type==='other'?path:other;
      writeFileSync(name,'unrelated',{mode:0o600});
      if(type==='symlink')symlinkSync(other,path);
      if(type==='hardlink')linkSync(other,path);
    }
    const before=readFileSync(path);
    assert.throws(()=>openLedger(folder),fails('STORAGE_UNAVAILABLE'));
    assert.deepEqual(readFileSync(path),before);
  }
});
