import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {syncBuiltinESMExports} from 'node:module';
import filesystem,{type BigIntStats} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {openLedger} from '../scripts/followup/ledger.ts';
import {Problem,command,type Source} from '../scripts/followup/model.ts';
const raises=(code:string)=>(e:unknown)=>e instanceof Problem&&e.code===code;

function setup(t:TestContext){
  const base=filesystem.mkdtempSync(join(tmpdir(),'998-journal-')),file=join(base,'followup.sqlite');
  const ledger=openLedger(base);
  const src:Source={storeId:'小店',skuId:'椰子',runId:'run-'+randomUUID(),inputVersion:'a'.repeat(64),
    parentVersion:null,baselineWindow:{start:'2024-11-01',end:'2024-11-07'},
    anomalyWindow:{start:'2024-11-08',end:'2024-11-14'},synthetic:true,outcome:'uncertain',cause:null,changeRatio:-0.25};
  const defaults={note:'核实到货',owner:'小王',due:null};
  const create=command({...defaults,runId:src.runId,inputVersion:src.inputVersion},randomUUID(),null);
  const {id}=ledger.save(create,()=>src);
  const next=()=>command({...defaults,action:'note'},randomUUID(),id,'"1"');
  ledger.save(next(),()=>assert.fail());
  const sample=filesystem.lstatSync(file,{bigint:true});
  const original=filesystem.lstatSync;
  let target='',calls=0,changes:(Partial<BigIntStats>|undefined)[]=[];
  const mocked=t.mock.method(filesystem,'lstatSync',(name:string,options:any)=>{
    if(name===target&&changes.length){
      calls++;
      const state=changes.shift();
      return state?Object.assign(Object.create(sample),state):undefined;
    }
    return original(name,options);
  });
  syncBuiltinESMExports();
  t.after(()=>{
    mocked.mock.restore();syncBuiltinESMExports();
    ledger.close();filesystem.rmSync(base,{recursive:true,force:true});
  });
  return {ledger,create,next,id,observe:(suffix:string,...states:typeof changes)=>{
    target=file+suffix;changes=states;calls=0;return ()=>calls;
  }};
}
const unlinked={nlink:0n};

test('F138: a disappearing private journal still returns the real CAS outcome without replay',t=>{
  const {ledger,create,id,next,observe}=setup(t);
  const cmd=next();
  const checks=observe('-journal',unlinked,undefined);
  assert.throws(()=>ledger.save(cmd,()=>assert.fail()),raises('STALE_EDIT'));
  assert.equal(checks(),2);
  assert.deepEqual(ledger.find(create.key),{id,revision:1,replayed:true});
  assert.equal(ledger.find(cmd.key),null);
  assert.equal(ledger.history(id).length,2);
  const {session}=ledger.metrics();
  assert.equal(session.stale,1);assert.equal(session.written,2);assert.equal(session.reopened,0);
  assert.equal(session.journalChecks,1);assert.equal(session.errors,0);
});
test('F138: only one fresh observation. Still disappearing means busy, not a replaced ledger',t=>{
  const {ledger,observe}=setup(t);
  for(const suffix of ['-journal','-wal','-shm']){
    const checks=observe(suffix,unlinked,unlinked);
    assert.throws(()=>ledger.list(),raises('LEDGER_BUSY'));assert.equal(checks(),2);
    const second=observe(suffix,unlinked,{nlink:1n});assert.equal(ledger.list().length,1);assert.equal(second(),2);
  }
  const {session}=ledger.metrics();
  assert.equal(session.journalChecks,6);assert.equal(session.reopened,0);
  assert.equal(session.busy,3);assert.equal(session.errors,0);
});
test('F138: a missing or replaced main file and unsafe sidecars remain protected',t=>{
  const {ledger,observe}=setup(t);
  for(const suffix of ['','-journal','-wal','-shm']){
    for(const state of [{nlink:2n},{mode:0o100644n},{isFile:()=>false}]){
      const checks=observe(suffix,state);
      assert.throws(()=>ledger.list(),raises('LEDGER_CHANGED'));assert.equal(checks(),1);
      if(suffix){
        const twice=observe(suffix,unlinked,state);
        assert.throws(()=>ledger.list(),raises('LEDGER_CHANGED'));assert.equal(twice(),2);
      }
    }
  }
  for(const state of [unlinked,{ino:0n},undefined]){
    const checks=observe('',state);
    assert.throws(()=>ledger.list(),raises(state?'LEDGER_CHANGED':'STORAGE_UNAVAILABLE'));assert.equal(checks(),1);
  }
  assert.equal(ledger.metrics().totals.events,2);
});
