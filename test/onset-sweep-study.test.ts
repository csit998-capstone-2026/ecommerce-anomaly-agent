import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sweepPairs,summaryOf,sampleSweeps,trialStats} from '../scripts/onset-sweep-study.ts';

test('R276: each profile covers all 60 shapes once; demand can be zero and dates arrive out of order',()=>{
  const manifest=[...sampleSweeps()];
  assert.equal(manifest.length,1440);
  const rows=[...sampleSweeps(1)];
  assert.ok(rows.every(r=>r.series.length===r.prior+r.length));
  assert.ok(rows.some(r=>r.series.some((v,i)=>i&&v.date<r.series[i-1]!.date)));
  const outcomes=summaryOf([...sweepPairs(rows)]);
  assert.equal(outcomes.n,60);
  assert.equal(outcomes.capped,60);
  assert.ok(outcomes.ordered<outcomes.naive);
  assert.ok(outcomes.ordered<outcomes.indexed);
  assert.ok(outcomes.stableFirst>0);
});
test('R277: pair times before aggregating and reject broken or truncated pairs',()=>{
  const runs=Array.from({length:12},(_,i)=>({before:i<6?3:2,after:i<6?3:1,orderedFirst:i%2===1}));
  const stats=trialStats(runs);
  assert.equal(stats.pairedMedian,.75);
  assert.equal(stats.faster,6);
  assert.throws(()=>trialStats(runs.slice(1)));
  assert.throws(()=>trialStats([...runs.slice(0,11),{...runs[11]!,after:0}]));
  assert.throws(()=>trialStats([...runs.slice(0,11),{...runs[11]!,orderedFirst:false}]));
});
