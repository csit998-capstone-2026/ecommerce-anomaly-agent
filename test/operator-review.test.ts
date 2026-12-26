import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import { operatorReview,readReviewInput } from '../src/experiments/operator-review.ts';

test('the operator review ties all five controlled comparisons to frozen artifacts without an identifier leak',async()=>{
  const r=await operatorReview();
  assert.equal(r.schema,'operator-review-v1');
  assert.match(r.fingerprint,/^[0-9a-f]{64}$/);
  assert.equal(r.dispatch.byShape.current.n,64);
  assert.equal(r.dispatch.extended.n,320);
  assert.equal(r.evidence.cases,294);
  assert.equal(r.routing.all.n,12288);
  assert.deepEqual(r.evidence.byBudget.map((x:any)=>x.budget),[16,32,64,128,512]);
  assert.equal(r.decision.groups,48);
  assert.equal(r.decision.n,960);
  assert.equal(r.decision.totals.allOld.reads,5760);
  assert.equal(r.decision.totals.allTimeline.correct,900);
  assert.equal(r.decision.totals['eligible-fixed4'].correct,r.decision.totals.adaptive4.correct);
  assert.equal(r.decision.totals['eligible-fixed4'].reads-r.decision.totals.adaptive4.reads,55);
  assert.equal(r.decision.totals.adaptive4.cost,8446);
  assert.equal(r.decision.totals.adaptive4.correct,947);
  assert.equal(Object.keys(r.decision.breakdown).length,20);
  const text=JSON.stringify(r);
  assert.doesNotMatch(text,/storeId|skuId|observations|op-[0-9a-f]{18}|private|observedDate|"rows":|\.ts"/);
  assert.ok(text.length<80000);
  const first=JSON.parse(await readFile(new URL('../eval/results/operator-study-first.json',import.meta.url),'utf8'));
  assert.deepEqual(r.decision.totals,first.summary.totals);
});

test('edited study code, ledger, label scope or stale index cannot serve as a verified figure',async()=>{
  for(const target of ['scripts/dispatch-study.ts','scripts/operator-corpus.ts','eval/results/routing-study.json',
    'eval/results/operator-study-first.json','specs/002-operator-reliability/challenge.md']){
    await assert.rejects(operatorReview(async path=>{
      const content=await readReviewInput(path);
      if(path!==target)return content;
      return Buffer.concat([content,Buffer.from(' ')]);
    }),/mismatch|changed|index|digest/i,target);
  }
});
