import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {localTokenizer} from '../src/experiments/replay.ts';
import {casesFor} from '../scripts/market/generate.ts';
import {assessInput,panel,byProduct} from '../scripts/question-study.ts';

test('one report generates a complete grid comparable to its prior API run',async()=>{
  const {input}=casesFor('confirmation',1)[5]!,copy=structuredClone(input);
  const result=await assessInput(input,await localTokenizer());
  assert.deepEqual(copy,input);
  const log=JSON.parse(await readFile(new URL('../eval/results/chain-study.json',import.meta.url),'utf8'));
  const http=log.trials[2].rows.find((v:any)=>v.mode==='clean'&&v.id===result.id);
  assert.equal(result.context,http.local.context);
  assert.equal(result.rows.length,36);
  const summary=panel([result]);
  assert.equal(summary.primary.n,1);assert.equal(summary.mainSix.n,6);
  assert.equal(summary.primary.cells.kept.both,1);
  assert.equal(summary.primary.cells.general.both,Number(log.trials[1].rows.find((v:any)=>
    v.mode==='clean'&&v.id===result.id).local.joint));
  assert.ok(summary.budgets[0]!.cells.kept.refs===0);
  assert.throws(()=>panel([result,result]));
  assert.throws(()=>panel([{...result,rows:result.rows.slice(0,-1)}]));
  assert.throws(()=>byProduct([result],1));
});
