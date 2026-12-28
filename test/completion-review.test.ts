import {test} from 'node:test';
import assert from 'node:assert/strict';
import {completionReview,sharedCompletionReview} from '../src/experiments/completion-review.ts';
import {readStudy,resultPath} from '../eval/completion-source.ts';

test('R146: protect dates, membership, forecasts and eligibility of the missing-day decision study',async()=>{
  const [a,b]=await Promise.all([sharedCompletionReview(),sharedCompletionReview()]);
  assert.equal(a,b);
  assert.equal(a.schema,'sales-completion-1');
  assert.equal(a.grid.errors,0);
  assert.equal(a.grid.cases,31200);
  assert.equal(a.inventory.candidates,240);
  assert.equal(a.inventory.eligible,211);
  assert.equal(a.decisions.usePriority,true);
  assert.equal(a.observed.summary.adaptive,1467);
  assert.equal(a.observed.byMask.recentEdges.adaptive,276);
  assert.equal(a.observed.byMask.recentEdges.original,275);
  assert.deepEqual(a.observed.groupResults.original,{wins:47,ties:7,losses:6});
  assert.equal(a.synthetic.summary.adaptive,13996);
  assert.doesNotMatch(JSON.stringify(a),/byGroup|\.ts"|skuId|customer|observationId|traceDigest/);
});

test('R146: changed day counts, ordering code, boundary conditions or mask construction invalidate the display',async()=>{
  for(const modified of [resultPath,'src/runtime/sales-completion.ts','src/algorithms/sales-screen.ts',
    'specs/002-operator-reliability/completion.md','scripts/weekday-study.ts','data/uci-replay/daily.csv']){
    await assert.rejects(completionReview(async name=>{
      const original=await readStudy(name);
      return name===modified?Buffer.concat([original,Buffer.from(' ')]):original;
    }),modified);
  }
});
