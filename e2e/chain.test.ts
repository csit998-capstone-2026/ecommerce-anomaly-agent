import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runBudget,compareBudgets} from '../scripts/chain/run.ts';
import {register,slots} from '../scripts/chain/plan.ts';

test('R377–381: actual HTTP retries, one- and two-branch recovery, late rejection, publication and bounded questions',async()=>{
  const inputs=await register();
  const samples=[inputs[0]!,inputs.find(x=>!x.next)!];
  const data=[];
  for(const slot of slots)data.push(await runBudget(slot,samples));
  const summary=compareBudgets(data);
  assert.equal(summary.sameBusiness,13);
  for(const trial of data){
    assert.equal(trial.rows.length,13);
    assert.equal(trial.counts.tasks,23);
    // Three held local tasks and five rejected first rounds of full resubmission.
    assert.equal(trial.counts.completed,15);
    assert.equal(trial.counts.failed,8);
    const row=(k:string)=>trial.rows.find(r=>r.mode===k)!;
    assert.equal(row('approval').local.status,'completed');
    assert.equal(row('approval').local.blocked,1);
    assert.equal(row('approval').local.decision,'defer');
    assert.equal(row('blocked').local.status,'failed');
    assert.equal(row('exhausted').local.status,'failed');
    assert.equal(row('early').local.recovered,1);
    assert.equal(row('together').local.recovered,2);
    assert.equal(row('together').local.repairs,1);
    assert.equal(row('late').restart!.length,2);
    const first=row('late').restart![0]!,second=row('late').restart![1]!;
    assert.equal(first.status,'failed');assert.equal(second.status,'completed');
    assert.equal(second.business,row('late').local.business);
    assert.equal(second.answers,row('late').local.answers);
    assert.ok(first.reads+second.reads>row('late').local.reads);
    if(!trial.budget)assert.deepEqual(row('clean').local.citations,[0,0,0]);
  }
  for(const change of [
    (x:any)=>x[0].rows.pop(),
    (x:any)=>x[1].rows[0].local.business='changed',
    (x:any)=>x[1].rows.reverse(),
    (x:any)=>x[1].budget=0,
    (x:any)=>x[0].rows[0].local.citations[0]++,
  ]){
    const corrupt=structuredClone(data);change(corrupt);
    assert.throws(()=>compareBudgets(corrupt));
  }
});
