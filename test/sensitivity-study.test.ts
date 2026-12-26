import assert from 'node:assert/strict';
import test from 'node:test';
import {loadBusinessDataset} from '../src/data/json-tools.ts';
import {salesSensitivity} from '../src/algorithms/sales-screen.ts';
import {auditInfluence,referenceInfluence,testThresholds} from '../scripts/sensitivity-study.ts';

test('R29-R32: the independent sweep tests both sides; the deposited result is never used as the oracle',()=>{
  const results=testThresholds();
  assert.equal(results.periodPairs,35*35);
  assert.equal(results.baseTotals,120);
  assert.equal(results.threshold,'1/10');
  assert.ok(results.comparisons>=35*35*120*2);
  assert.ok(results.onBoundary>0&&results.previousMismatches>0);
  assert.equal(results.currentMismatches,0);
});

test('R30: reject incorrect omissions, unavailable counts and effect ranking, even if the original classification matches',async()=>{
  const sample=await loadBusinessDataset('data/uci-replay/example.json');
  const {diagnosisCase:scope,observations}=sample;
  const calculated=salesSensitivity(scope,observations)!;
  const expected=referenceInfluence(sample);
  assert.doesNotThrow(()=>auditInfluence(calculated,expected));
  assert.equal(expected?.flipCount,11);
  for(const change of [{checked:33},{unavailable:2},{flipCount:10},{triggered:false},{examples:calculated.examples.toReversed()},
    {changeNeeded:65},{level:'stable'},{minRatio:null},{maxRatio:.5}]){
    assert.throws(()=>auditInfluence({...calculated,...change},expected));
  }
  const first=observations.find(r=>r.status==='ok')!;
  const duplicate={...first,source:'separate',observationId:'valid-duplicate'};
  const plus={...sample,observations:[duplicate,...observations]};
  assert.deepEqual(referenceInfluence(plus),expected);
  const conflict={...sample,observations:[{...duplicate,value:0},...observations]};
  assert.equal(referenceInfluence(conflict),null);
  assert.throws(()=>auditInfluence(calculated,null));
});
