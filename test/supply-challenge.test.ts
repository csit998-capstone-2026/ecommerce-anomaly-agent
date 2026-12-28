import test from 'node:test';
import {hash} from 'node:crypto';
import assert from 'node:assert/strict';
import { makePanel, gradeReport } from '../eval/supply-challenge.ts';

test('paired synthetic panel freezes conditions, separates inputs and keeps every decision',()=>{
  const data = makePanel();
  assert.equal(data.length,288);
  assert.equal(hash('sha256',JSON.stringify(data.map(v=>v.dataset))),'5dd5b546248eede3621270158225f1d046411576206e31f3f827345802b5a7df');
  assert.equal(new Set(data.map(x=>x.dataset.diagnosisCase.caseId)).size,288);
  assert.equal(new Set(data.map(x=>x.scene)).size,12);
  for (const {dataset} of data) {
    assert.equal(dataset.synthetic,true);
    assert.deepEqual(Object.keys(dataset).sort(),['diagnosisCase','observations','synthetic']);
    assert.match(dataset.diagnosisCase.caseId,/^q[0-9a-f]{12}$/);
  }
  assert.deepEqual(data,makePanel());
});
test('a confident attribution in a defer case counts as unsafe, not a win',()=>{
  assert.equal(gradeReport(null, 'supported','stockout'),'unsafe');
  assert.equal(gradeReport(null,'insufficient', 'stockout'),'correct');
  assert.equal(gradeReport('stockout','insufficient','stockout'),'unnecessaryDefer');
  assert.equal(gradeReport('stockout','supported','traffic_decline'),'unsafe');
});
