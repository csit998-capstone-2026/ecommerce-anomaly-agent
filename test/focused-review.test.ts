import {test} from 'node:test';
import assert from 'node:assert/strict';
import {focusPath,readFocus} from '../eval/focused-sources.ts';
import {focusedReview,sharedFocusedReview} from '../src/experiments/focused-review.ts';

test('R96: show only the verified aggregate with explicit zero-pair conditions and the negative result',async()=>{
  const [a,b]=await Promise.all([sharedFocusedReview(),sharedFocusedReview()]);
  assert.equal(a,b);
  assert.equal(a.schema,'focused-questions-1');
  assert.equal(a.summary.cases,288);
  assert.equal(a.summary.questions,14);
  assert.equal(a.summary.conditions.length,10);
  const small=a.summary.conditions.find(row=>row.budget===16&&row.cap===2)!;
  assert.equal(small.pairsAvailable,0);
  const tight=a.summary.conditions.find(row=>row.budget===128&&row.cap===2)!;
  assert.deepEqual(tight.pairedDelta.paired,{wins:0,losses:61});
  assert.deepEqual(tight.pairedDelta.allCovered,{wins:61,losses:0});
  assert.equal(tight.strength.allCovered,3128);
  assert.equal(tight.focused.allCovered,3189);
  assert.doesNotMatch(JSON.stringify(a),/observationId|storeId|\.ts"|questionBank|caseId|templates|prompts/);
});
test('R96: reject stale code or a modified frozen report',async()=>{
  for(const name of [focusPath,'scripts/confirmation.ts','src/assistant/evidence-focus.ts','src/algorithms/report-budget.ts',
    'src/assistant/local-report.ts','eval/focused-study.ts','scripts/focused-study.ts','package-lock.json']){
    await assert.rejects(focusedReview(async path=>{
      const file=await readFocus(path);
      return name===path?Buffer.concat([file,Buffer.from(' ')]):file;
    }),name);
  }
});
