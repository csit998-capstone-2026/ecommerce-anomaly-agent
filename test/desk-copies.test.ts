import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {hash,randomUUID} from 'node:crypto';
import {chmod,link,mkdir,mkdtemp,readFile,readdir,rename,rm,stat,symlink,truncate,writeFile} from 'node:fs/promises';
import {openLedger} from '../scripts/followup/ledger.ts';
import {command,type Source} from '../scripts/followup/model.ts';
import {makeCopy,verifyCopy,recoverCopy,location} from '../scripts/desk-copies/files.ts';
import {request,invoke} from '../scripts/desk-copies.ts';

const digest=(s:string|Buffer)=>hash('sha256',s);
const source=(i:number):Source=>({runId:'run-'+randomUUID(),inputVersion:digest('s'+i),parentVersion:i?digest('s'+(i-1)):null,
  baselineWindow:{start:'2026-01-01',end:'2026-01-07'},anomalyWindow:{start:'2026-01-08',end:'2026-01-14'},
  storeId:'privateShop',skuId:'privateItem',changeRatio:-.3,synthetic:true,outcome:'investigate',cause:'stockout'});
const ref=(s:Source)=>({runId:s.runId,inputVersion:s.inputVersion});
const form={owner:'私人姓名',due:'2026-01-16',note:'未公开处理说明'};
async function home(t:TestContext){
  const root=await mkdtemp(join(tmpdir(),'desk-copies-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const local=join(root,'data/local');await mkdir(local,{recursive:true,mode:0o700});
  const folder=join(local,'followup');
  return {root,local,folder,path:join(folder,'followup.sqlite')};
}
async function sample(t:TestContext){
  const h=await home(t),db=openLedger(h.folder);
  const [one,two,three]=[source(0),source(1),source(2)] as const;
  const key=randomUUID(),first=command({...form,...ref(one)},key,null);
  const {id}=db.save(first,()=>one);
  const linked=command({...form,...ref(three),via:[ref(two)],action:'attach'},randomUUID(),id,'"1"');
  db.save(linked,()=>three,()=>two);
  const start=command({...form,action:'start'},randomUUID(),id,'"3"');
  db.save(start,()=>assert.fail());
  const done=command({...form,action:'finish',due:null},randomUUID(),id,'"4"');
  db.save(done,()=>assert.fail());
  db.close();
  return {...h,id,key,one,two,three,first,linked,start,done};
}
const failed=(code:string)=>(e:any)=>e.code===code;
test('F86–89: missing database remains absent, an explicitly created empty ledger can be copied; closed copies do not mutate',async t=>{
  const {root,folder,local}=await home(t);
  await assert.rejects(makeCopy(root),failed('NO_LEDGER'));
  assert.deepEqual(await readdir(local),[]);
  const ledger=openLedger(folder);
  const a=await makeCopy(root),b=await makeCopy(root);ledger.close();
  assert.notEqual(a.id,b.id);
  assert.deepEqual(a.counts,{items:0,events:0,closed:0,receipts:0,versions:0,via:0});
  const dir=location(root,'copies',a.id);
  assert.deepEqual((await readdir(dir)).sort(),['followup.sqlite','manifest.json']);
  for(const child of ['','manifest.json','followup.sqlite'])assert.equal((await stat(join(dir,child))).mode&0o077,0);
  assert.deepEqual(await verifyCopy(root,a.id),a);
  assert.equal(a.sha256,digest(await readFile(join(dir,'followup.sqlite'))));
  assert.equal(a.bytes,(await stat(join(dir,'followup.sqlite'))).size);
});
test('F90–93/95: two independent points in time retain complete actions, predecessors, receipt and versions',async t=>{
  const s=await sample(t),a=await makeCopy(s.root);
  assert.deepEqual(a.counts,{items:1,events:5,closed:1,receipts:4,versions:3,via:1});
  const db=openLedger(s.folder);
  db.save(command({...form,action:'reopen'},randomUUID(),s.id,'"5"'),()=>assert.fail());
  db.close();
  const b=await makeCopy(s.root);
  const old=digest(await readFile(s.path));
  assert.equal(b.counts.events,6);assert.equal(b.counts.closed,0);
  for(const original of [a,b,a]){
    const recovered=await recoverCopy(s.root,original.id);
    assert.deepEqual(recovered.counts,original.counts);
    const dir=location(s.root,'recovery',recovered.id);
    const view=openLedger(join(dir,'data/local/followup'));
    assert.equal(view.history(s.id).length,original.counts.events);
    for(const src of [s.one,s.two,s.three])assert.equal(view.binding(src.inputVersion),s.id);
    for(const [cmd,revision] of [[s.first,1],[s.linked,3],[s.start,4],[s.done,5]] as const){
      const expected={id:s.id,revision,replayed:true};
      assert.deepEqual(view.find(cmd.key),expected);
      assert.deepEqual(view.save(cmd,()=>assert.fail()),expected);
      assert.throws(()=>view.save({...cmd,note:'内容不同'},()=>assert.fail()),failed('KEY_CONFLICT'));
    }
    assert.throws(()=>view.save({...s.start,key:digest('new')},()=>assert.fail()),failed('STALE_EDIT'));
    if(original===a)view.save(command({...form,action:'reopen'},randomUUID(),s.id,'"5"'),()=>assert.fail());
    view.close();assert.deepEqual(await verifyCopy(s.root,original.id),original);
    assert.equal(digest(await readFile(s.path)),old);
  }
  assert.equal((await readdir(join(s.local,'recovery'))).length,3);
  await rename(s.folder,join(s.local,'unavailable'));
  assert.deepEqual((await recoverCopy(s.root,b.id)).counts,b.counts);
  await assert.rejects(stat(s.path),failed('ENOENT'));
});
test('F91: first registration can start at a reviewed child without inventing a registration or a receipt for its parents',async t=>{
  const h=await home(t),db=openLedger(h.folder);
  const a=source(0),b=source(1),c=source(2);
  const cmd=command({...form,...ref(c)},randomUUID(),null);
  db.save(cmd,()=>c,v=>v.parentVersion===b.inputVersion?b:a);db.close();
  const copy=await makeCopy(h.root);
  const r=await recoverCopy(h.root,copy.id);
  assert.equal(r.counts.versions,1);assert.equal(r.counts.via,0);
  const view=openLedger(join(location(h.root,'recovery',r.id),'data/local/followup'));
  assert.equal(view.binding(a.inputVersion),null);
  assert.throws(()=>view.save(command({...form,...ref(a)},randomUUID(),null),()=>a),failed('RELATED_REGISTRATION'));
  view.close();
});
test('F94: strict invocation and private output; paths, narratives, identifiers and keys stay out of stdout and manifest',async t=>{
  const s=await sample(t);
  for(const args of [[],['--backup','extra'],['--restore'],['--verify'],['--recover','../../old'],['--verify','x','y']])
    assert.throws(()=>request(args),failed('USAGE'));
  const out=await invoke(s.root,['--backup']);assert.equal(out.code,0);
  const [id]=await readdir(join(s.local,'copies'));
  const note=await readFile(join(location(s.root,'copies',id!),'manifest.json'),'utf8');
  const validation=await invoke(s.root,['--verify',id!]);assert.equal(validation.code,0);
  const restored=await invoke(s.root,['--recover',id!]);assert.equal(restored.code,0);
  assert.ok(out.message.includes(id!)&&validation.message.includes(id!)&&restored.message.includes('recovery'));
  for(const line of [out.message,validation.message,restored.message,note])
    for(const secret of [s.one.storeId,s.one.skuId,s.key,s.start.key,s.id,s.one.inputVersion,form.owner,form.note,s.root])
      assert.ok(!line.includes(secret));
  const result=await invoke(s.root,['--verify',randomUUID()]);
  assert.ok(result.code>0&&!result.message.includes(s.root));
});

test('F96: reject external directories, extra files, missing markers, changed bytes and bad metadata',async t=>{
  const s=await sample(t);
  for(const kind of ['short','extra','mismatch','missing','tamper','link','other-reader','no-pin','wrong-total']){
    const a=await makeCopy(s.root),dir=location(s.root,'copies',a.id);
    const main=join(dir,'followup.sqlite'),file=join(dir,'manifest.json');
    if(kind==='short')await truncate(main,11);
    if(kind==='extra')await writeFile(main+'-journal','a');
    if(kind==='mismatch')await writeFile(file,JSON.stringify({...a,id:randomUUID()}));
    if(kind==='missing')await rename(file,join(s.root,'orphan'));
    if(kind==='tamper'){const bytes=await readFile(main);bytes[100]!^=8;await writeFile(main,bytes)}
    if(kind==='link')await link(main,join(s.root,'sibling'));
    if(kind==='other-reader')await chmod(dir,0o755);
    if(kind==='no-pin')await writeFile(file,'{}\n');
    if(kind==='wrong-total')await writeFile(file,JSON.stringify({...a,counts:{...a.counts,events:3}})+'\n');
    await assert.rejects(verifyCopy(s.root,a.id));await assert.rejects(recoverCopy(s.root,a.id));
  }
  await assert.rejects(stat(join(s.local,'recovery')),failed('ENOENT'));
  const a=await makeCopy(s.root);
  await rename(join(s.local,'copies'),join(s.root,'outside'));await symlink(join(s.root,'outside'),join(s.local,'copies'));
  await assert.rejects(verifyCopy(s.root,a.id),failed('PROTECTION'));await assert.rejects(makeCopy(s.root),failed('PROTECTION'));
  await rename(s.folder,join(s.local,'moved'));await symlink(join(s.local,'moved'),s.folder);
  assert.throws(()=>location(s.root,'copies','..'),failed('USAGE'));
  await assert.rejects(makeCopy(s.root),failed('PROTECTION'));
});
test('F91/96: reject incomplete or inconsistent event chains even if a storage digest is recomputed',async t=>{
  const s=await sample(t);
  for(const sql of [
    "UPDATE events SET entry=json_set(entry,'$.note','Changed') WHERE seq=4",
    "UPDATE events SET entry=json_set(entry,'$.source.skuId','Wrong') WHERE seq=3",
    "UPDATE events SET entry=json_set(entry,'$.status','closed') WHERE seq=3",
    "UPDATE events SET entry=json_set(entry,'$.source.parentVersion',NULL) WHERE seq=2",
    "UPDATE events SET command_key=replace(command_key,'/0','/2') WHERE seq=2",
    "UPDATE events SET source_version=NULL WHERE seq=2",
    "UPDATE events SET intent='lost' WHERE seq=3",
    'DELETE FROM events WHERE seq>2',
    'DELETE FROM events WHERE seq=4',
    'UPDATE events SET revision=7 WHERE seq=5',
    'PRAGMA application_id=123',
    'PRAGMA user_version=77',
    'CREATE TABLE stray(x INT)'
  ]){
    const a=await makeCopy(s.root),dir=location(s.root,'copies',a.id),file=join(dir,'followup.sqlite');
    const db=new DatabaseSync(file);db.exec(sql);db.close();
    const contents=await readFile(file);
    const replacement={...a,sha256:digest(contents),bytes:contents.length};
    await writeFile(join(dir,'manifest.json'),JSON.stringify(replacement)+'\n');
    await assert.rejects(verifyCopy(s.root,a.id),failed('INVALID_COPY'));
    await assert.rejects(recoverCopy(s.root,a.id));
  }
  await assert.rejects(stat(join(s.local,'recovery')),failed('ENOENT'));
});
test('F99: uncommitted transaction remains invisible and an exclusive lock fails with bounded waiting', {timeout:8000},async t=>{
  const s=await sample(t),db=new DatabaseSync(s.path);
  t.after(()=>db.close());
  db.exec("BEGIN IMMEDIATE; UPDATE events SET entry='{}'");
  const old=await makeCopy(s.root);
  assert.equal(old.counts.events,5);
  db.exec('ROLLBACK; BEGIN EXCLUSIVE');
  await assert.rejects(makeCopy(s.root),failed('BUSY'));
  db.exec('ROLLBACK');
  assert.equal((await readdir(join(s.local,'copies'))).length,1);
  const view=openLedger(s.folder);
  view.save(command({...form,action:'reopen'},randomUUID(),s.id,'"5"'),()=>assert.fail());view.close();
  const next=await makeCopy(s.root);assert.equal(next.counts.events,6);
  assert.equal((await verifyCopy(s.root,old.id)).counts.events,5);
});

test('F104–105: callbacks observe only page counts, not customer fields; all data remains committed at one instant',async t=>{
  const s=await sample(t);
  const live=openLedger(s.folder);
  live.save(command({...form,action:'reopen'},randomUUID(),s.id,'"5"'),()=>assert.fail());
  const next=(n:number)=>command({...form,action:'note',note:'测'.repeat(480)},randomUUID(),s.id,JSON.stringify(String(n)));
  for(let i=6;i<166;i++)live.save(next(i),()=>assert.fail());
  const log:(string|number)[]=[];
  const result=await makeCopy(s.root,(stage,remaining)=>{
    log.push(stage==='part'?remaining:stage);
    if(stage==='part'&&log.length===2)live.save(next(166),()=>assert.fail());
  });
  assert.equal(live.history(s.id).length,167);live.close();
  assert.equal(log[0],'begin');assert.equal(log.at(-1),'copied');assert.ok(log.length>=3);
  assert.ok(log.slice(1,-1).every(v=>typeof v==='number'&&v>0));
  assert.ok([166,167].includes(result.counts.events));await verifyCopy(s.root,result.id);
});
