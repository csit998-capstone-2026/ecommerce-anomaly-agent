import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {planScenarios,loadStudyInputs,runTrial,compareStrategies,summarizeTrials} from '../eval/repair-study.ts';
import {versionOf} from '../src/runtime/requests.ts';

test('R58: fixed inputs generate paired cases only for clean reads and pre-existing populated metrics',async()=>{
  const inputs=await loadStudyInputs();
  assert.equal(inputs.length,12);
  assert.equal(inputs.filter(d=>d.synthetic).length,11);
  assert.equal(new Set(inputs.map(versionOf)).size,12);
  const cases=await planScenarios(inputs.at(-1)!);
  assert.deepEqual(cases.filter(x=>x.metric).map(x=>x.metric),Array(6).fill('units_sold'));
  assert.deepEqual(cases.filter(x=>!x.metric).map(x=>x.fault),['clean','reverse']);
  assert.equal(cases.filter(x=>x.group==='recoverable').length,4);
  assert.equal(cases.filter(x=>x.group==='denied').length,2);
});

test('R58: compare isolation, full restart, a single path and local repair using actual calls on a fixed input',async()=>{
  const input=(await loadStudyInputs())[1];
  const original=structuredClone(input);
  const trial=await compareStrategies(input,2,'omit','units_sold');
  const {late,restart,single,local}=trial.results;
  assert.equal(late.state,'isolated');
  assert.notEqual(single.state,'matched');
  assert.equal(restart.state,'matched');
  assert.equal(local.state,'matched');
  assert.equal(restart.restarts,1);
  assert.equal(local.restarts,0);
  assert.equal(local.repairs,1);
  assert.equal(restart.scans,1);
  assert.equal(local.scans,1);
  assert.equal(restart.calls,local.calls+1);
  assert.equal(restart.calls,restart.ledger.length);
  assert.equal(local.calls,local.ledger.length);
  assert.equal(restart.ledger.filter(r=>r.metric==='visitors').length,2);
  assert.equal(local.ledger.filter(r=>r.metric==='visitors').length,1);
  assert.deepEqual(input,original);
  assert.equal(local.work,local.ledger.reduce((sum,e)=>sum+e.cost,0));
  assert.equal(local.costViolations,0);
  assert.deepEqual(local.ledger.filter(r=>r.metric==='units_sold').map(r=>r.path),['index','scan']);
});

test('R58: no wrong publication, fake savings on uncontested controls, or extra call when approval blocks fallback',async()=>{
  const input=(await loadStudyInputs())[1];
  const clean=await compareStrategies(input,2,'clean');
  const reverse=await compareStrategies(input,2,'reverse');
  const neither=await compareStrategies(input,2,'both','units_sold');
  const blocked=await compareStrategies(input,2,'approval','units_sold');
  for(const test of [clean,reverse]){
    assert.equal(test.results.local.state,'matched');
    assert.equal(test.results.local.calls,test.results.restart.calls);
    assert.equal(test.results.local.scans,0);
  }
  for(const trial of [neither,blocked]){
    assert.equal(trial.results.local.state,'isolated');
    assert.equal(trial.results.local.forbidden,0);
  }
  assert.equal(blocked.results.local.scans,0);
  assert.equal(neither.results.local.scans,1);
  assert.equal(blocked.results.local.ledger.some(r=>r.path==='scan'&&r.metric==='units_sold'),false);
  const totals=summarizeTrials([clean,reverse,neither,blocked]);
  assert.equal(totals.all.n,4);
  assert.equal(totals.all.inputs,1);
  assert.equal(totals.controls.n,2);
  assert.equal(totals.denied.n,2);
  assert.equal(totals.denied.local.isolated,2);
  assert.equal(totals.all.local.wrong,0);
  assert.equal(totals.controls.savedCalls,0);
  assert.throws(()=>summarizeTrials([clean,clean]));
});

test('R58: ledger follows the actual attempt order, does not consume held-out outcomes to choose a failing request',async()=>{
  const data=JSON.parse(await readFile('data/rehearsal/timing.json','utf8'));
  const first=await runTrial(data,'local','alter','price');
  assert.equal(first.published,true);
  assert.ok(first.result);
  assert.equal(first.repairs,1);
  assert.equal(first.restarts,0);
  assert.ok(first.ledger.filter(row=>row.metric==='price'&&row.faulted).length===1);
  assert.ok(first.ledger.every(row=>row.cost>0));
  assert.deepEqual(await runTrial(data,'local','alter','price'),first);
  const row=await compareStrategies(data,1,'alter','price');
  assert.doesNotMatch(JSON.stringify(row),/observedDate|storeId|skuId|recommendation|sourceUpdatedAt|synthetic|scopeId/);
});
