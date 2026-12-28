import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {loadReference} from '../scripts/operator-roundtrip-reference.ts';
import {checkRegression,archived} from '../scripts/attempt-consistency.ts';

const file=(name:string)=>readFile(new URL('../eval/archive/attempt-consistency/'+name+'.json',import.meta.url));
test('R514,R519: old failures identify exactly the 23 legal repeat cases and the paired replay restores all of them',async()=>{
  assert.deepEqual(await archived(),{inputs:288,previouslyShown:265,unavailable:23,rechecks:35,
    previousUnaffected:265,restored:23,replayed:288});
  for(const key of ['missed','restored'] as const){
    const bytes=await file(key);
    await assert.rejects(archived({[key]:Buffer.concat([bytes,Buffer.from(' ')])}));
  }
});
test('R515: swapping a failed ID for an unrelated success, a dropped profile or changed answer cannot pass on totals',async()=>{
  const before=JSON.parse((await file('missed')).toString());
  const after=JSON.parse((await file('restored')).toString());
  const {rows}=await loadReference();
  const bad=[
    (a:any)=>a.failures[1].id=a.failures[0].id,
    (a:any)=>a.failures[1].id=a.events[0].id,
    (a:any)=>a.failures[1].message='unrelated failure',
    (a:any)=>a.events[0].predictionDigest='a'.repeat(64),
    (_a:any,b:any)=>b.events[0].id=b.events[1].id,
    (_a:any,b:any)=>b.events[0].reads++,
    (_a:any,b:any)=>b.events[0].profile=2,
    (_a:any,b:any)=>b.finishHash='x'.repeat(64),
    (_a:any,b:any)=>b.events.reverse(),
  ];
  for(const f of bad){
    const [a,b]=structuredClone([before,after]);f(a,b);
    assert.throws(()=>checkRegression(a,b,rows),f.toString());
  }
});

test('R517: the UI cross-check preserves every original batch, not just grand totals',async()=>{
  const {compareBatches}=await import('../scripts/attempt-consistency.ts');
  const old=await file('desk-before');
  const recent=JSON.parse((await readFile('eval/results/workbench-study.json')).toString());
  assert.equal(compareBatches(old,recent),798);
  assert.throws(()=>compareBatches(Buffer.concat([old,Buffer.from(' ')]),recent));
  const copy=structuredClone(recent);
  copy.groups[0].batches[5]='9'.repeat(64);
  assert.throws(()=>compareBatches(old,copy));
  const renamed=structuredClone(recent);renamed.version='workbench-1';
  assert.throws(()=>compareBatches(old,renamed));
  const screen=await file('screen');
  await assert.rejects(archived({screen:Buffer.concat([screen,Buffer.from(' ')])}));
});

test('R537,R543: every archived interface release agrees on the 798 paired batches and the actual browser records',async()=>{
  const {checkScreens}=await import('../scripts/attempt-consistency.ts');
  const released=JSON.parse((await readFile('eval/results/workbench-study.json')).toString());
  const totals=await checkScreens(released);
  assert.deepEqual(totals,{physical:798,trial:798});
  const proof=await file('coverage-trial');
  await assert.rejects(checkScreens(released,{'coverage-trial':Buffer.concat([proof,Buffer.from(' ')])}));
  const archivedDesk=JSON.parse((await file('desk-trial')).toString());
  await assert.rejects(checkScreens(archivedDesk));
  const edited=structuredClone(released);
  edited.groups[1].batches.shift();
  await assert.rejects(checkScreens(edited));
  const changed=await file('desk-physical');
  await assert.rejects(checkScreens(released,{'desk-physical':Buffer.concat([changed,Buffer.from('\n')])}));
});
