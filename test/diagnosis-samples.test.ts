
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {createJsonReadOnlyTools,loadBusinessDataset} from '../src/data/json-tools.ts';

// Two synthetic inputs cover both ways the analysis can stop. Neither needs a
// model or a service. They are contract tests, separate from the shop UI data.
async function diagnose(id:'02'|'04') {
  const data=await loadBusinessDataset('data/mock-v1/files/examples/sample-'+id+'.json');
  assert.equal(data.synthetic,true);
  const report=await diagnoseWithTools(data.diagnosisCase,createJsonReadOnlyTools(data));
  assert.equal(report.trace.at(-1)?.kind,'stop');
  assert.equal(report.verification.caseId,data.diagnosisCase.caseId);
  return report;
}

test('M5 keeps a later stockout separate from the first fall in traffic',async()=>{
  const {verification}=await diagnose('02');
  assert.equal(verification.status,'supported');
  assert.equal(verification.initialCause,'traffic_decline');
  assert.equal(verification.laterCause,'stockout');
});

test('M5 withholds attribution when the inputs are incomplete, even with a ranked candidate',async()=>{
  const {ranking,verification}=await diagnose('04');
  assert.ok(ranking.length>0);
  assert.equal(verification.status,'insufficient');
  assert.equal(verification.initialCause,undefined);
  assert.equal(verification.laterCause,undefined);
});
