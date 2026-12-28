import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {conditions,storeWeek} from '../scripts/rounds/simulate.ts';
import {record} from '../scripts/rounds/judge.ts';
import {locked,seal,rowsFor,reconstruct,assertIdentical,rollup} from '../scripts/round-study.ts';

test('S21: the declared files and options are immutable, publication refuses replacement',async t=>{
  const plan=await locked();
  assert.equal(plan.stores.confirmation.n,240);
  assert.equal(plan.primary,3);assert.equal(plan.repeats,2000);
  for(const p of ['scripts/rounds/screen.js','web/daily-csv.js','scripts/rounds/judge.ts','specs/005-store-rounds/experiment.md'])
    assert.match(plan.files[p],/^[0-9a-f]{64}$/);
  assert.deepEqual(plan,await locked());
  const root=await mkdtemp(join(tmpdir(),'store-review-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'plan.json');
  await seal(path,JSON.stringify(plan));
  await assert.rejects(seal(path,'other'));
  const raw=await readFile(path,'utf8');
  assert.equal(raw,JSON.stringify(plan));assert.throws(()=>assertIdentical(raw+' ',raw));
});
test('S21–S22: reconstruct all five condition sequences per store and inspect aggregates',()=>{
  const selected=rowsFor('development',4);
  assert.equal(selected.length,20);
  for(const [i,key] of conditions.entries()){
    assert.deepEqual(selected[i],record(0,key,storeWeek('development',0)[key]));
    assert.equal(selected[5+i]!.store,1);
  }
  const bytes=selected.map(r=>JSON.stringify(r)+'\n').join('');
  const checked=reconstruct(bytes,'development',4);
  assert.deepEqual(checked,selected);
  for(const problem of [bytes+'\n',bytes.replace(/"P\d+"/,'"P99"'),bytes.replace('"store":1','"store":3'),
    bytes.slice(10),bytes.replace(/"observed":\d+/, '"observed":-1')])
    assert.throws(()=>reconstruct(problem,'development',4));
  const draft=rollup(checked,'development','f'.repeat(64));
  assert.equal(draft.adopt,null);assert.equal(draft.results.mix[3].n,4);
  assert.equal(draft.results.spike[1].n,4);assert.equal(draft.results.common[5].n,4);
  assert.ok(draft.control);assert.throws(()=>rollup(checked,'confirmation','f'.repeat(64)));
  assert.throws(()=>rollup(checked.slice().reverse(),'development','f'.repeat(64)));
});
