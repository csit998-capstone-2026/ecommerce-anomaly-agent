import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {auditBatch,checkRetryRow,recoverRow} from '../scripts/retry-audit.ts';
import {profile,scenario,states} from '../scripts/retry-budget/sample.ts';

const read=(name:string)=>readFile('eval/results/retry-'+name,'utf8');
const lines=await read('confirmation.ndjson').then(s=>s.trim().split('\n'));
const scenarioAt=(i:number)=>scenario(profile('confirmation',Math.floor(i/10)),states[i%10]!);

test('B34: all actions are reconstructed, both with and without an affordable alternative',()=>{
  for(const i of [0,20,21,22,23,24,25,26,27,28,29,54,104]){
    const detail=checkRetryRow(scenarioAt(i),recoverRow(lines[i]!));
    assert.equal(detail.inputCount,64);
    assert.equal(detail.comparisons,64*9);
    if(i===20){
      assert.ok(detail.pairs>=63);
      assert.equal(detail.results.balanced.better,2);assert.equal(detail.results.balanced.worse,10);
      assert.deepEqual(detail.results.balanced.options,[['p0>p1',9],['p0>p2',55]]);
    }
  }
});
test('B34: reject unknown aliases, cycles, and order-dependent forward aliases',()=>{
  for(const ref of ['reference','oracle','bad','__proto__','toString',[],null]){
    const x=JSON.parse(lines[20]!);x.methods.reference=ref;
    assert.throws(()=>recoverRow(JSON.stringify(x)));
  }
});
test('B34–35 a changed quote, result bit, distribution, label, fingerprint or cohort fails independently of file pins',()=>{
  const line=lines[20]!;
  for(const corrupt of [
    (x:any)=>x.state='common',(x:any)=>x.first='p1',(x:any)=>x.inputs='',
    (x:any)=>x.split=false,(x:any)=>x.weights[0].n++,(x:any)=>x.methods.balanced.cost--,
    (x:any)=>x.methods.balanced.better++,(x:any)=>x.methods.balanced.success+=1e-9,
    (x:any)=>x.methods.previousRetry.uniformCost=NaN,(x:any)=>x.methods.previousBoth.selection='',
    (x:any)=>x.methods.oracle.options[0][0]='not-approved',(x:any)=>x.methods.half.result='foo',
    (x:any)=>x.methods.single.expected=Infinity,(x:any)=>x.methods.reference.initialFailed--,
    (x:any)=>x.methods.average.withoutRetry=1,(x:any)=>x.methods.conservative.reads++
  ]){
    const row=recoverRow(line);corrupt(row);assert.throws(()=>checkRetryRow(scenarioAt(20),row));
  }
  const start=scenarioAt(20);
  start.actual[0]!.ok[0]=!start.actual[0]!.ok[0];
  assert.throws(()=>checkRetryRow(start,recoverRow(line)));
  assert.throws(()=>checkRetryRow(scenario(profile('development',2),'independent'),recoverRow(line)));
});
test('B35 approximate and measured results, names and gate decisions cannot be silently edited',async()=>{
  const text=await read('development.ndjson'),stats=JSON.parse(await read('development.json'));
  const validation=auditBatch('development',text,stats);
  assert.equal(validation.profiles,64);assert.equal(validation.rows,640);
  assert.equal(validation.comparisons,640*64*9);
  for(const corrupt of [
    (x:any)=>x.cases.common.methods.balanced.good++,
    (x:any)=>x.decision.passed=false,
    (x:any)=>x.paired.reference.better--,
    (x:any)=>x.primary.single.actual+=.0001,
    (x:any)=>x.cases.wrong.mislabeled++,
    (x:any)=>x.cases.price.gain=NaN
  ]){
    const data=structuredClone(stats);corrupt(data);
    assert.throws(()=>auditBatch('development',text,data));
  }
  assert.throws(()=>auditBatch('confirmation',text,stats));
  assert.throws(()=>auditBatch('development',text.slice(text.indexOf('\n')+1),stats));
});
