import assert from 'node:assert/strict';
import {test} from 'node:test';
import {calendarTrials,checkReview,describeTrials,reference} from '../scripts/weekday-study.ts';
import {reviewWeekdays} from '../src/runtime/weekday-review.ts';

const samples=calendarTrials();

test('R114–116: each complete store calendar has six logically paired masks and immutable reference outcomes',()=>{
  const all=samples;
  assert.equal(all.length,1728);
  assert.equal(new Set(all.map(x=>x.key)).size,1728);
  const groups=new Map<string,boolean>();
  for(const x of all){
    const key=x.profile+'/'+x.condition;
    if(groups.has(key))assert.equal(groups.get(key),x.full);
    groups.set(key,x.full);
    if(x.condition==='steady'||x.condition==='minus9')assert.equal(x.full,false);
    if(x.condition==='minus10'||x.condition==='minus20')assert.equal(x.full,true);
    const n=x.input.observations.length;
    assert.equal(n,x.mask==='full'?56:x.mask==='lostHigh'?49:x.mask==='sparse'?32:x.mask==='interleaved'?42:52);
  }
  assert.equal(groups.size,288);
});
test('R114: independent exact reference rejects altered sign, coverage, and threshold even with close decimal text',()=>{
  const x=samples.find(r=>r.condition==='minus10'&&r.mask==='full')!;
  const p=reviewWeekdays(x.input.diagnosisCase,x.input.observations)!;
  assert.equal(p.level,'stable');
  const other=reference(x.input);
  assert.equal(other!.raw,true);
  assert.equal(checkReview(x.input,p).mixes,6);
  for(const change of [(r:typeof p)=>r.alternatives[0]!.triggered=false,
    (r:typeof p)=>r.alternatives[2]!.ratio=-.2,(r:typeof p)=>r.days[0]!.baselineDays++,
    (r:typeof p)=>r.shared--,(r:typeof p)=>r.rawTriggered=false]){
    const bad=structuredClone(p);change(bad);
    assert.throws(()=>checkReview(x.input,bad));
  }
});
test('R116: preserve inapplicable cases in the results. Never call a missing judgement a successful check',()=>{
  const trials=samples.slice(0,6);
  const rows=trials.map(x=>({...x,
    result:reviewWeekdays(x.input.diagnosisCase,x.input.observations)}));
  const summary=describeTrials(rows);
  assert.equal(summary.n,6);
  assert.equal(summary.unavailable,1);
  assert.equal(summary.comparable,5);
  assert.equal(summary.caught+summary.missed+summary.unavailableWrong,summary.rawErrors);
  assert.equal(summary.caught+summary.additionalWarnings,summary.warnings);
  assert.equal(summary.reversal+summary.sensitive,summary.warnings);
  assert.equal(summary.stable+summary.warnings,summary.comparable);
  assert.throws(()=>describeTrials([]));
  assert.throws(()=>describeTrials([...rows,rows[0]!]));
});
