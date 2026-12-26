import test from 'node:test';
import assert from 'node:assert/strict';
import {digestOf} from '../src/runtime/requests.ts';
import {preflightMatches,browserVersion} from '../web/intake.js';
import {readFile} from 'node:fs/promises';

const example=JSON.parse(await readFile('data/mock-v1/files/examples/sample-01.json','utf8'));
const response={valid:true,scope:structuredClone(example.diagnosisCase),
  inputVersion:digestOf(example),observationCount:example.observations.length};
test('R74: browser versions agree with local validation for sorted fields, UTF-8 and business snapshots',async()=>{
  for(const input of [example,JSON.parse('{"汉字":3,"n":0,"a":{"toString":null,"__proto__":1},"m":"a\\n漢字"}'),
    [{zz:-0,价格:5e-7,empty:null,list:[1.5,3]}],{...example,observations:example.observations.toReversed()}]){
    assert.equal(await browserVersion(input),digestOf(input));
  }
  assert.notEqual(await browserVersion({...example,observations:example.observations.toReversed()}),response.inputVersion);
  let nest:object={};
  for(let i=0;i<35;i++)nest={x:nest};
  await assert.rejects(()=>browserVersion(nest));
});
test('R74: check both version and declared scope, period and observation count',async()=>{
  assert.ok(await preflightMatches(example,response));
  for(const edit of [{inputVersion:'0'.repeat(64)},{scope:null},{scope:{...response.scope,skuId:'other'}},
    {scope:{...response.scope,storeId:'other'}},{scope:{...response.scope,anomalyWindow:response.scope.baselineWindow}},
    {scope:{...response.scope,baselineWindow:null}},{observationCount:0}]){
    assert.equal(await preflightMatches(example,{...response,...edit}),false);
  }
});
