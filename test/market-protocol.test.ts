import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runMethods} from '../scripts/market/methods.ts';
import {baseMethods,points} from '../scripts/market/judge.ts';
import {validateRows,saveOnce,sourceReceipt,writeSample} from '../scripts/market-study.ts';
import {casesFor} from '../scripts/market/generate.ts';

test('R349: only the six business metrics and quotes go into a run, an old unrelated fixture exercises every path',async()=>{
  const input=JSON.parse(await readFile('data/rehearsal/gap.json','utf8'));
  const prices={units_sold:1,visitors:1,paid_orders:2,price:5,promotion_active:5,stock_on_hand:2};
  const before=JSON.stringify(input);
  const result=await runMethods(input,prices);
  assert.deepEqual(Object.keys(result.cells),baseMethods);
  assert.deepEqual(result,await runMethods(input,prices));
  assert.equal(before,JSON.stringify(input));
  assert.equal(result.cells.allOld.reads.length,6);
  assert.equal(result.cells.allTimeline.reads.length,6);
  for(const k of baseMethods){
    const cell=result.cells[k];
    assert.ok(cell.reads.startsWith('uv')&&cell.reads.length<=(k.endsWith('2')?4:6));
    assert.ok(Number.isFinite(cell.score));
    assert.equal(points('defer',cell,prices).reads,cell.reads.length);
  }
  assert.ok(!Object.hasOwn(result,'truth'));
  assert.equal(result.cells.adaptive4.decision,'defer');
});
test('R348/R355: recording is exclusive and checks ordered examples and version, no opportunistic overwrite',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'market-input '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const p=join(dir,'test.json');
  await saveOnce(p,{a:1});
  await assert.rejects(saveOnce(p,{b:2}));
  assert.deepEqual(JSON.parse(await readFile(p,'utf8')),{a:1});
  const s=await sourceReceipt();
  assert.ok(s.files['scripts/market/generate.ts']&&s.files['scripts/market/robust.ts']&&s.files['scripts/market/judge.ts']);
  assert.ok(s.files['scripts/market/methods.ts']&&s.files['specs/002-operator-reliability/market.md']);
  assert.match(s.runtime,/^[0-9a-f]{64}$/);
  const ex=casesFor('development',0)[0]!;
  const row={id:ex.input.diagnosisCase.caseId,truth:ex.truth,costs:ex.costs,cells:{},stability:null};
  assert.throws(()=>validateRows('development',[row as any]));
  assert.throws(()=>validateRows('confirmation',Array(96*13).fill(row)));
  const text=writeSample('development',0,'natural');
  assert.deepEqual(JSON.parse(text),ex.input);
  assert.ok(!text.includes('truth')&&!text.includes('natural'));
  assert.throws(()=>writeSample('development',0,'unknown'));
  assert.throws(()=>writeSample('development',18,'natural'));
});
