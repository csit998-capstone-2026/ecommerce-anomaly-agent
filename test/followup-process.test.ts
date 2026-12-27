import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLedger} from '../scripts/followup/ledger.ts';
import {command,keyDigest,type Source} from '../scripts/followup/model.ts';

const path=new URL('./helpers/followup-peer.ts',import.meta.url);
test('F10: independent writers, a crash after local insert and a lost response after commit', {timeout:20000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'shop-peers-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source:Source={runId:'run-'+randomUUID(),inputVersion:'c'.repeat(64),storeId:'A',skuId:'B',
    baselineWindow:{start:'2026-01-01',end:'2026-01-07'},anomalyWindow:{start:'2026-01-08',end:'2026-01-14'},
    outcome:'normal',synthetic:true,cause:null,changeRatio:0,parentVersion:null};
  const form={owner:'复查人',note:'核对日报',due:null};
  const key=randomUUID();
  const create=command({...form,runId:source.runId,inputVersion:source.inputVersion},key,null);
  const ledger=openLedger(dir);
  t.after(()=>ledger.close());
  function child(){
    const cp=fork(path,[dir],{execArgv:[],stdio:['ignore','ignore','inherit','ipc'],detached:false});
    t.after(()=>{if(cp.connected)cp.disconnect()});
    const exit=once(cp,'exit');
    return {cp,exit,ready:Promise.race([once(cp,'message').then(([m])=>m),exit.then(()=>{throw Error('worker exited before opening file')})])};
  }
  const lose=child();assert.equal(await lose.ready,'ready');
  lose.cp.send({mode:'after',create,source});
  assert.equal((await lose.exit)[0],31);
  const receipt=ledger.find(keyDigest(key))!;
  assert.ok(receipt);assert.equal(receipt.revision,1);
  assert.deepEqual(ledger.save(create,()=>assert.fail()),receipt);
  const {id}=receipt;
  const abort=child();assert.equal(await abort.ready,'ready');
  abort.cp.send({mode:'during',id});
  assert.equal((await abort.exit)[0],32);
  assert.equal(ledger.list()[0]!.revision,1);
  assert.equal(ledger.history(id).length,1);

  // A short lock during startup must be covered even by schema inspection.
  const lock=new DatabaseSync(join(dir,'followup.sqlite'));
  lock.exec('BEGIN EXCLUSIVE');
  try{
    const late=child();
    const release=setTimeout(()=>lock.exec('ROLLBACK'),300);
    try{
      assert.equal(await late.ready,'ready');
      late.cp.disconnect();assert.equal((await late.exit)[0],0);
    }finally{clearTimeout(release)}
  }finally{lock.close()}
  const peers=Array.from({length:6},child);
  await Promise.all(peers.map(async x=>assert.equal(await x.ready,'ready')));
  const race=async(items:unknown[])=>{
    const returns=peers.map(({cp,exit})=>Promise.race([once(cp,'message').then(([result])=>result),exit.then(()=>{throw Error('writer lost')})]));
    peers.forEach(({cp},i)=>cp.send({mode:'write',command:items[i]}));
    return Promise.all(returns);
  };
  const edits=peers.map((_,n)=>command({...form,action:'start',owner:'成员'+n},randomUUID(),id,'"1"'));
  const start=await race(edits);
  const winner=start.findIndex(r=>r.revision===2);
  assert.ok(winner>=0);
  assert.equal(start.filter(r=>r.code==='STALE_EDIT').length,5);
  const same=command({...form,action:'finish',note:'已核实'},randomUUID(),id,'"2"');
  const finish=await race(peers.map(()=>same));
  assert.equal(finish.filter(r=>r.replayed===false).length,1);
  assert.equal(finish.filter(r=>r.replayed===true).length,5);
  for(const {cp} of peers)cp.disconnect();
  for(const {exit} of peers)assert.equal((await exit)[0],0);
  const records=ledger.history(id);
  assert.equal(records[1]!.owner,edits[winner]!.owner);
  assert.deepEqual(records.map(r=>r.status),['pending','working','closed']);
  assert.equal(ledger.metrics().totals.events,3);
});
