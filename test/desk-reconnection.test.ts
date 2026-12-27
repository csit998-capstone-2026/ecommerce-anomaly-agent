import {test,type TestContext} from 'node:test';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,copyFileSync,chmodSync,renameSync,
  statSync,existsSync,linkSync,unlinkSync,mkdirSync} from 'node:fs';
import {Problem,command,type Source} from '../scripts/followup/model.ts';
import {openLedger} from '../scripts/followup/ledger.ts';
const raises=(code:string)=>(e:unknown)=>e instanceof Problem&&e.code===code;
const row=():Source=>({
  storeId:'草木',skuId:'松-01',runId:'run-'+randomUUID(),inputVersion:'b'.repeat(64),
  parentVersion:null,baselineWindow:{start:'2026-01-01',end:'2026-01-07'},
  anomalyWindow:{start:'2026-01-08',end:'2026-01-14'},synthetic:true,outcome:'uncertain',cause:null,changeRatio:-0.3
});
const form={owner:'经手人',due:'2026-02-01',note:'核对门店库存'};
const create=(s:Source)=>command({...form,runId:s.runId,inputVersion:s.inputVersion},randomUUID(),null);
const note=(id:string,v:number)=>command({...form,action:'note'},randomUUID(),id,'"'+v+'"');
function open(t:TestContext){
  const base=mkdtempSync(join(tmpdir(),'mounted-check-'));
  const folder=join(base,'介质 01#?'),file=join(folder,'followup.sqlite');
  const handles:DatabaseSync[]=[],uris:string[]=[];
  const s=row(),op=create(s);
  const ledger=openLedger(folder,(uri:string)=>{
    uris.push(uri);
    const db=new DatabaseSync(uri);
    handles.push(db);return db;
  });
  t.after(()=>{ledger.close();rmSync(base,{recursive:true,force:true})});
  return {folder,base,file,ledger,handles,uris,op,s};
}

test('F120/F122/F124: a lost reader reopens the same file once without resetting accepted totals or session',t=>{
  const {ledger,op,s,handles,uris}=open(t);
  const {id}=ledger.save(op,()=>s);
  const old=ledger.metrics();
  assert.equal(handles.length,1);
  handles[0]!.close();
  assert.equal(ledger.list().at(0)?.id,id);
  assert.equal(handles.length,2);
  assert.equal(ledger.history(id).length,1);
  assert.equal(ledger.find(op.key)?.id,id);
  assert.equal(ledger.preview(s).existingId,id);assert.equal(ledger.binding(s.inputVersion),id);
  assert.equal(ledger.save(op,()=>assert.fail()).replayed,true);
  const m=ledger.metrics();
  assert.equal(m.session.since,old.session.since);
  assert.deepEqual(m.totals,old.totals);
  assert.equal(m.session.written,1);assert.equal(m.session.replayed,1);
  assert.equal(m.session.reopened,1);assert.equal(m.session.retriedReads,1);
  assert.equal(m.session.errors,0);
  assert.ok(uris.every(x=>x.endsWith('?mode=rw')));
  assert.doesNotMatch(JSON.stringify(m),/介质|经手人|松-01|sqlite|草木/);
  ledger.close();
  assert.throws(()=>ledger.list(),raises('STORAGE_UNAVAILABLE'));
  assert.equal(handles.length,2);
});
test('F121: missing parent, missing database and lookalike files never create an empty ledger',t=>{
  const {ledger,folder,file,base,s,op}=open(t);
  const ack=ledger.save(op,()=>s);
  const out=join(base,'unplugged');
  renameSync(folder,out);
  assert.throws(()=>ledger.list(),raises('STORAGE_UNAVAILABLE'));
  assert.throws(()=>ledger.save(note(ack.id,1),()=>s),raises('STORAGE_UNAVAILABLE'));
  assert.ok(!existsSync(folder));
  mkdirSync(folder,{mode:0o700});copyFileSync(join(out,'followup.sqlite'),file);
  assert.throws(()=>ledger.metrics(),raises('LEDGER_CHANGED'));
  const bytes=readFileSync(file);
  assert.throws(()=>ledger.save(note(ack.id,1),()=>s),raises('LEDGER_CHANGED'));
  assert.deepEqual(readFileSync(file),bytes);
  renameSync(folder,join(base,'alien'));renameSync(out,folder);
  assert.equal(ledger.history(ack.id).length,1);
  const held=file+'.keep';
  renameSync(file,held);assert.throws(()=>ledger.find(op.key),raises('STORAGE_UNAVAILABLE'));
  assert.ok(!existsSync(file));
  writeFileSync(file,bytes,{mode:0o600});assert.throws(()=>ledger.list(),raises('LEDGER_CHANGED'));
  unlinkSync(file);renameSync(held,file);
  assert.equal(ledger.find(op.key)?.id,ack.id);
  assert.equal(ledger.metrics().session.reopened,2);
});
test('F121/F125: unsafe modes and extra links are refused until the original private file is restored',t=>{
  const {ledger,file,folder}=open(t);
  for(const [path,unsafe,allowed] of [[file,0o644,0o600],[folder,0o755,0o700]] as const){
    chmodSync(path,unsafe);assert.throws(()=>ledger.metrics(),raises('LEDGER_CHANGED'));chmodSync(path,allowed);
    assert.equal(ledger.metrics().totals.items,0);
  }
  linkSync(file,file+'.also');
  assert.throws(()=>ledger.list(),raises('LEDGER_CHANGED'));unlinkSync(file+'.also');
  assert.deepEqual(ledger.list(),[]);
});
test('F122/F123: an error after a real COMMIT never invokes the write twice. The original key retrieves it',t=>{
  const {ledger,handles,op,s}=open(t);
  const c=handles[0]!,old=c.exec.bind(c);
  let commits=0,resolutions=0;
  c.exec=(sql:string)=>{old(sql);if(sql==='COMMIT'){commits++;throw Error('lost acknowledgement')}};
  assert.throws(()=>ledger.save(op,()=>{resolutions++;return s}),raises('STORAGE_UNAVAILABLE'));
  assert.equal(commits,1);assert.equal(resolutions,1);
  const a=ledger.find(op.key);assert.ok(a);assert.equal(a.revision,1);
  assert.deepEqual(ledger.save(op,()=>assert.fail()),a);
  assert.throws(()=>ledger.save({...op,note:'changed'},()=>s),raises('KEY_CONFLICT'));
  const v=ledger.metrics();
  assert.equal(v.totals.events,1);assert.equal(v.session.replayed,1);
  assert.equal(v.session.uncertain,1);assert.equal(v.session.errors,1);
  assert.equal(v.session.reopened,1);
});
test('F123: losing a transaction before commit yields no receipt. No automatic resubmission',t=>{
  const {ledger,handles,s,op}=open(t);
  const c=handles[0]!,execute=c.exec.bind(c);
  let attempts=0;
  c.exec=(sql:string)=>{if(sql==='COMMIT'){attempts++;throw Error('interrupted')}execute(sql)};
  assert.throws(()=>ledger.save(op,()=>s),raises('STORAGE_UNAVAILABLE'));
  assert.equal(ledger.find(op.key),null);
  assert.deepEqual(ledger.list(),[]);assert.equal(attempts,1);
  assert.equal(ledger.save(op,()=>s).replayed,false);
  assert.equal(ledger.metrics().totals.events,1);
});
test('F125: detect a rolled-back or edited last-seen event even if file and path match',t=>{
  const {ledger,handles,file,s,op}=open(t);
  const initial=readFileSync(file);
  const ack=ledger.save(op,()=>s);
  handles.at(-1)!.close();
  const bytes=readFileSync(file),ino=statSync(file).ino;
  writeFileSync(file,initial);
  assert.equal(statSync(file).ino,ino);
  assert.throws(()=>ledger.list(),raises('LEDGER_CHANGED'));
  assert.deepEqual(readFileSync(file),initial);
  writeFileSync(file,bytes);
  const other=new DatabaseSync(file);
  other.exec("UPDATE events SET entry=json_set(entry,'$.note','edited')");
  other.close();
  assert.throws(()=>ledger.save(note(ack.id,1),()=>s),raises('LEDGER_CHANGED'));
  writeFileSync(file,bytes);
  assert.equal(ledger.find(op.key)!.id,ack.id);
});
test('F122/F125: busy is distinct from a broken channel and another writer may extend the original file',t=>{
  const {ledger,handles,file,folder,op,s}=open(t);
  const {id}=ledger.save(op,()=>s);
  const lock=new DatabaseSync(file);
  lock.exec('BEGIN IMMEDIATE');assert.throws(()=>ledger.save(note(id,1),()=>s),raises('LEDGER_BUSY'));lock.exec('ROLLBACK');
  lock.close();
  assert.equal(handles.length,1);assert.equal(ledger.metrics().session.reopened,0);
  const b=openLedger(folder);
  handles[0]!.close();b.save(note(id,1),()=>assert.fail());b.close();
  assert.equal(ledger.history(id).length,2);
  assert.throws(()=>ledger.save(note(id,1),()=>s),raises('STALE_EDIT'));
  assert.equal(ledger.save(note(id,2),()=>s).revision,3);
  assert.equal(ledger.metrics().session.busy,1);
});

test('F125: an unchanged pathname does not authorize switching application or on-disk version',t=>{
  const {ledger,file,op,s}=open(t);
  const b=new DatabaseSync(file);
  const app=b.prepare('PRAGMA application_id').get()!.application_id;
  b.exec('PRAGMA application_id=77');
  assert.throws(()=>ledger.save(op,()=>s),raises('LEDGER_CHANGED'));
  b.exec('PRAGMA application_id='+app);
  assert.equal(ledger.metrics().totals.events,0);
  b.exec('PRAGMA user_version=2');
  assert.throws(()=>ledger.metrics(),raises('LEDGER_CHANGED'));
  b.exec('PRAGMA user_version=1');
  b.close();
  assert.deepEqual(ledger.list(),[]);
});
test('F125: an old row may not disappear behind the last retained anchor during a reconnect',t=>{
  const {ledger,file,op,s,handles}=open(t);
  const {id}=ledger.save(op,()=>s);
  ledger.save(note(id,1),()=>s);
  handles.at(-1)!.close();
  const b=new DatabaseSync(file);b.exec("DELETE FROM events WHERE seq=1");b.close();
  assert.throws(()=>ledger.list(),raises('LEDGER_CHANGED'));
});
test('F122: an inaccessible reader may reopen once but cannot loop or count a failed retry as recovered',t=>{
  const root=mkdtempSync(join(tmpdir(),'test-retry-limit-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let opens=0,fail=false;
  const ledger=openLedger(root,(uri:string)=>{
    opens++;
    const db=new DatabaseSync(uri);
    const run=db.exec.bind(db);
    let opened=false;
    db.exec=(q:string)=>{
      if(fail&&opened&&q==='BEGIN')throw Object.assign(Error('temporary IO'),{code:'ERR_SQLITE_ERROR',errcode:10});
      run(q);
      if(q.startsWith('COMMIT;'))opened=true;
    };
    return db;
  });
  fail=true;assert.throws(()=>ledger.metrics(),raises('STORAGE_UNAVAILABLE'));
  assert.equal(opens,2);
  fail=false;
  assert.equal(ledger.metrics().session.retriedReads,0);assert.equal(opens,3);ledger.close();
});
