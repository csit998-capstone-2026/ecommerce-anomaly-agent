import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {lock,runBatch,pairWith,writeOnce,identical,identify} from '../scripts/allocation-study.ts';

test('S93/95: match both primary and stress rows and fail closed on drift or missing pilot',async t=>{
  const signature=await lock();
  assert.equal(Object.keys(signature.files).length>=10,true);
  assert.deepEqual(signature.batches.confirmation,{n:320,seed:904271});
  const d=runBatch('development',signature,4);
  const c=runBatch('confirmation',signature,4);
  assert.equal(d.detail.length,4);assert.equal(c.rows.length,60);
  assert.deepEqual(d,runBatch('development',signature,4));
  assert.notEqual(d.trace,c.trace);
  assert.equal(d.rows.filter(r=>r.mode==='shared').length,12);
  assert.throws(()=>runBatch('development',signature,3));
  assert.throws(()=>pairWith(c,d));
  assert.throws(()=>pairWith({...d,plan:'changed'},c));
  assert.equal(pairWith(d,c).ratios.length,4);
  assert.notEqual(identify({...signature,files:{}}),d.plan);
  const folder=await mkdtemp(join(tmpdir(),'select-audit-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const file=join(folder,'d.json');
  await assert.rejects(identical(file,d));
  await writeOnce(file,d);await identical(file,d);
  await assert.rejects(writeOnce(file,c));
  for(const invalid of [{...d,trace:c.trace},{...d,detail:[]},{...d,rows:d.rows.slice(0,-1)},
    {...d,pairs:{...d.pairs,swap:d.pairs.volume,unexpected:1}}])await assert.rejects(identical(file,invalid));
  assert.equal(JSON.parse(await readFile(file,'utf8')).batch,'development');
});
