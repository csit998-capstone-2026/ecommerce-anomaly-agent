import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {casesFor} from '../scripts/market/generate.ts';
import {runPair} from '../scripts/direction/read.ts';
import {calibrate,totals} from '../scripts/direction/judge.ts';
import {checkRecord,sha,fresh,validateLegacy,assertPlan,decision} from '../scripts/direction-study.ts';

test('D26: the first record is exclusive and all input, program and contract identities must agree',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'direction-plan-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const path=join(folder,'plan.json');
  const expected={program:sha('trial'),development:sha('a'),confirmation:sha('b')};
  const bytes=JSON.stringify(expected)+'\n';
  await fresh(path,bytes);
  await assert.rejects(fresh(path,'replacement'));
  const actual=await readFile(path,'utf8');
  assert.equal(actual,bytes);
  assertPlan(expected,actual);
  for(const k of Object.keys(expected))assert.throws(()=>assertPlan({...expected,[k]:sha('c')},actual));
  assert.throws(()=>assertPlan(expected,actual+' '));
});
test('D22/D26: every legacy raw prediction and its price table remain joined to one visible input and hidden label',async()=>{
  const sample=casesFor('confirmation',0)[3]!;
  const {input,costs,truth}=sample;
  const pair=await runPair(input,costs);
  const expected={id:input.diagnosisCase.caseId,costs,primary:truth.primary,loose:truth.loose,
    product:truth.product,stratum:0,scenario:truth.scenario};
  const row={...expected,...pair};
  const locked=JSON.parse(await readFile('eval/results/market-confirmation.json','utf8')).rows[3];
  checkRecord(row,expected);validateLegacy(row,locked);
  assert.equal(totals([row],calibrate([row])).n,1);
  for(const patch of [{id:'different'},{product:8},{scenario:'natural'},{primary:'normal'},
    {costs:{...costs,visitors:9}},{caseId:'no reason to retain this'},{inputs:sample.input}]){
    assert.throws(()=>checkRecord({...row,...patch},expected));
  }
  for(const change of [
    (x:any)=>x.adaptive.score+=.05,
    (x:any)=>x.full.decision='normal',
    (x:any)=>x.adaptive.reads+='s',
    (x:any)=>x.costs.paid_orders++,
    (x:any)=>x.scenario='unrecognized'
  ]){
    const edit=structuredClone(row);change(edit);assert.throws(()=>validateLegacy(edit,locked));
  }
  assert.throws(()=>checkRecord({...row,full:{...row.full,notes:'remove'}},expected));
});
test('D24/D25: a held-out gain does not undo a failed development rule and unrelated savings remain separate',()=>{
  const flags={m4:true,m5:true,savings:true},ci={fullGuard:{correct:[1,2]},selected:{correct:[.01,7]}};
  assert.deepEqual(decision(flags,flags,ci),flags);
  for(const k of Object.keys(flags)){
    const partial={...flags,[k]:false};
    assert.deepEqual(decision(partial,flags,ci),partial);
    assert.deepEqual(decision(flags,partial,ci),partial);
  }
  assert.deepEqual(decision(flags,flags,{...ci,fullGuard:{correct:[0,2]}}),{...flags,m4:false});
  assert.deepEqual(decision(flags,flags,{...ci,selected:{correct:[-.2,7]}}),{...flags,m5:false});
});
