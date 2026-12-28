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

const bundle=(id:string,n:number,s:Source,...via:Source[])=>command({
  ...form,action:'attach',...bind(s),via:via.map(bind)},randomUUID(),id,JSON.stringify(String(n)));

test('F15/F18/F19: every version or none, including a failure after the first SQL insert and same key after restart',t=>{
  const {path,folder}=workspace(t),ledger=openLedger(folder);
  const base=sample('a'),mid=sample('b',base.inputVersion),end=sample('c',mid.inputVersion);
  const before=(s:Source)=>s.runId===end.runId?mid:null;
  const {id}=ledger.save(begin(base),()=>base);
  const details=ledger.preview(end,before);
  assert.equal(details.parentId,id);assert.deepEqual(details.via,[mid]);
  const op=bundle(id,1,end,mid);
  const force=new DatabaseSync(path);
  force.exec("CREATE TRIGGER interrupted BEFORE INSERT ON events WHEN NEW.revision=3 BEGIN SELECT RAISE(ABORT,'stop'); END;");
  assert.throws(()=>ledger.save(op,()=>end,before),fails('STORAGE_UNAVAILABLE'));
  force.exec('DROP TRIGGER interrupted');
  assert.equal(ledger.history(id).length,1);
  assert.equal(ledger.find(op.key),null);assert.equal(ledger.binding(mid.inputVersion),null);
  assert.equal(ledger.metrics().session.batches,0);
  const receipt=ledger.save(op,()=>end,before);
  assert.deepEqual(receipt,{id,revision:3,replayed:false});
  const rows=ledger.history(id);
  assert.deepEqual(rows.map(r=>r.source.inputVersion[0]),['a','b','c']);
  assert.deepEqual(rows.map(r=>r.action),['create','attach','attach']);
  assert.notEqual(rows[1]!.note,op.note);assert.equal(rows[2]!.note,op.note);
  assert.equal(ledger.binding(mid.inputVersion),id);
  assert.equal(ledger.metrics().session.written,2);
  assert.equal(ledger.metrics().session.batches,1);assert.equal(ledger.metrics().session.batchReports,2);
  const keys=force.prepare('SELECT command_key FROM events ORDER BY revision').all().map(r=>r.command_key);
  assert.ok(typeof keys[1]==='string'&&!/^[a-f0-9]{64}$/.test(keys[1]));
  force.close();ledger.close();
  const next=openLedger(folder);t.after(()=>next.close());
  next.save(edit(id,3,'start'),()=>assert.fail());
  assert.deepEqual(next.save(op,()=>assert.fail()),{...receipt,replayed:true});
  assert.throws(()=>next.save({...op,via:[bind(base)]},()=>assert.fail()),fails('KEY_CONFLICT'));
  assert.equal(next.history(id).length,4);assert.equal(next.metrics().session.batches,0);
});

test('F16/F17: ancestry reservation prevents backwards duplicates, sibling forks and cross-scope or missing hops',t=>{
  const {folder}=workspace(t),ledger=openLedger(folder);t.after(()=>ledger.close());
  const root=sample('a'),one=sample('b',root.inputVersion),two=sample('c',one.inputVersion);
  const before=(s:Source)=>s===two?one:null;
  assert.throws(()=>ledger.preview(two,()=>({...one,skuId:'different'})),fails('NOT_SUCCESSOR'));
  assert.throws(()=>ledger.preview(two,()=>({...one,parentVersion:two.inputVersion})),fails('NOT_SUCCESSOR'));
  const item=ledger.save(begin(two),()=>two,before);
  for(const s of [root,one,sample('d',root.inputVersion),sample('e',one.inputVersion)]){
    assert.equal(ledger.preview(s).relatedId,item.id);
    assert.throws(()=>ledger.save(begin(s),()=>s),fails('RELATED_REGISTRATION'));
  }
  assert.equal(ledger.list().length,1);
  assert.equal(ledger.binding(root.inputVersion),null);
  // An independent file with the same store and SKU can start its own follow-up.
  const independent=sample('f');
  ledger.save(begin(independent),()=>independent);
  assert.equal(ledger.list().length,2);
});

test('F17/F24: only an explicit ordered chain matching the actual retained versions may be appended',t=>{
  const {folder}=workspace(t),db=openLedger(folder);t.after(()=>db.close());
  const root=sample('a'),m=sample('b',root.inputVersion),n=sample('c',m.inputVersion),end=sample('d',n.inputVersion);
  const parent=(s:Source)=>s===end?n:s===n?m:null;
  const {id}=db.save(begin(root),()=>root);
  for(const via of [[m],[n],[n,m],[sample('e'),n]]){
    const op=bundle(id,1,end,...via);
    assert.throws(()=>db.save(op,()=>end,parent),fails('PATH_CHANGED'));
    assert.equal(db.find(op.key),null);
  }
  assert.throws(()=>db.save(edit(id,1,'attach',end),()=>end,parent),fails('PATH_CHANGED'));
  assert.throws(()=>db.save(begin(end),()=>end,parent),fails('PARENT_REGISTERED'));
  assert.equal(db.history(id).length,1);
  assert.equal(db.save(bundle(id,1,end,m,n),()=>end,parent).revision,4);
  assert.deepEqual(db.history(id).map(r=>r.source.inputVersion[0]),['a','b','c','d']);
});

test('F18: refuse a batch that would span the per-item capacity before committing its prefix',t=>{
  const {folder}=workspace(t),a=openLedger(folder);t.after(()=>a.close());
  const root=sample('a'),m=sample('b',root.inputVersion),end=sample('c',m.inputVersion);
  const {id}=a.save(begin(root),()=>root);
  for(let i=1;i<199;i++)a.save(edit(id,i,'note'),()=>assert.fail());
  const op=bundle(id,199,end,m);
  assert.throws(()=>a.save(op,()=>end,s=>s===end?m:null),fails('REVISION_LIMIT'));
  assert.equal(a.history(id).length,199);assert.equal(a.find(op.key),null);
  assert.equal(a.save(edit(id,199,'attach',m),()=>m).revision,200);
});

test('F24: reject empty, repeated, excessive, malformed or misplaced intermediate references',()=>{
  const s=sample('a'),id=randomUUID();
  const m=bind(sample('b'));
  for(const via of [null,[],[m,m],[m,bind(s)],[{...m,note:'x'}],['v'],Array(20).fill(m)]){
    assert.throws(()=>command({...form,action:'attach',...bind(s),via},randomUUID(),id,'"1"'),fails('INVALID_FORM'));
  }
  assert.throws(()=>command({...form,...bind(s),via:[m]},randomUUID(),null),fails('INVALID_FORM'));
  assert.throws(()=>command({...form,action:'start',via:[m]},randomUUID(),id,'"1"'),fails('INVALID_FORM'));
  assert.equal(command({...form,...bind(s)},randomUUID(),null).via,undefined);
});
