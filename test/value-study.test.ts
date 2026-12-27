import assert from 'node:assert/strict';
import {test} from 'node:test';
import {casesFor} from '../scripts/market/generate.ts';
import {experiment,fragment,checkCase,summary,cases} from '../scripts/value-study.ts';
import {limits} from '../scripts/value-prompt/grade.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {getEncoding} from 'js-tiktoken';

const enc=getEncoding('cl100k_base');
const count=(s:string)=>enc.encode(s,[],[]).length;
const input=casesFor('confirmation',0)[1]!.input;
const variant=fragment(input);
test('R601: alternate provenance blocks runs without changing values, decisions or original data',async()=>{
  assert.notEqual(versionOf(input),versionOf(variant));
  assert.deepEqual(input.observations.map(x=>({...x,source:''})),variant.observations.map(x=>({...x,source:''})));
  assert.equal(new Set(variant.observations.filter(o=>o.metric==='visitors').map(o=>o.source)).size,2);
  const a=await experiment(input,count,count);
  const b=await experiment(variant,count);
  checkCase(a,input,true);checkCase(b,variant,false);
  assert.equal(a.decision,b.decision);assert.equal(a.reads,b.reads);
  assert.equal(a.cl.length,6);assert.ok(a.cl.every(q=>q.grid.length===limits.length));
  assert.deepEqual(a.cl,a.alt);
  assert.equal(b.alt,undefined);
  for(const changed of [{reads:-1},{version:versionOf(variant)},{cl:a.cl.slice(1)},{alt:[]},{decision:''}]){
    assert.throws(()=>checkCase({...a,...changed},input,true));
  }
});
test('R601/R607: excluding scarce or difficult products cannot improve the published denominator',()=>{
  const plan=cases();
  assert.equal(plan.length,1560);
  assert.equal(plan.filter(p=>p.alternate).length,312);
  assert.deepEqual([plan[0]!.product,plan[1247]!.product,plan[1248]!.product,plan[1559]!.product],[0,95,3,26]);
  assert.throws(()=>summary([]));
});
