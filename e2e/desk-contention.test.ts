import test from 'node:test';
import assert from 'node:assert/strict';
import {run} from '../scripts/desk-contention/io.ts';
import {lock,serialize,parse} from '../scripts/desk-contention.ts';

test('F73–82: use two real HTTP processes and all 32 cells once, no prescribed winner',async()=>{
  const rows:any[]=[],signature=await lock();
  const final=await run(true,async row=>{rows.push(row)});
  assert.deepEqual(final,[{items:32,events:128,closed:0}]);
  assert.equal(rows.length,32);
  const text=serialize(rows,signature,true),r=parse(text,signature,true);
  assert.equal(r.n,32);assert.equal(r.decision,null);
  assert.equal(r.totals.checks,64);assert.equal(r.totals.tasks,96);
  assert.equal(r.totals.reads,576);
  assert.ok(r.totals.attempts>=32*20+16);
  assert.deepEqual(rows.filter(x=>x.method==='warm').map(x=>x.reuse),Array(8).fill([true,true]));
  assert.deepEqual(rows.filter(x=>x.method==='fresh').map(x=>x.reuse),Array(8).fill([false,false]));
  assert.equal(signature,await lock());
});
