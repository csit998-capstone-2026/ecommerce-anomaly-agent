import {test} from 'node:test';
import assert from 'node:assert/strict';
import {onsetSensitivity,renderOnsetReview} from '../web/business-view.js';
import {brute,generate} from '../scripts/onset-study.ts';
import {onsetSensitivity as indexed} from '../scripts/onset-index.js';

function compare(row:{baseline:any;anomaly:any;series:any[]}){
  const {baseline:b,anomaly:a,series:s}=row;
  const old=indexed(b,a,s)!,current=onsetSensitivity(b,a,s)!,simple=brute(b,a,s);
  for(const actual of [old,current]){
    assert.equal(actual.original,simple.original);
    assert.deepEqual(actual.changes,simple.changes);
  }
  assert.ok(current.comparisons<=simple.comparisons);
  assert.ok(current.comparisons<=current.checked+8*(s.length-current.checked));
  assert.equal(current.strategy,'ordered');
  return current;
}
test('R272–275: a date can only move later within a single exclusion weekday; never carry the cursor to another weekday',()=>{
  for(const r of generate(3)){
    const current=compare(r);
    if(r.mode==='zero'){
      assert.equal(current.decidedByFirst,true);
      assert.equal(current.comparisons,1);
    }
  }
});
test('R273–274: retain tied days, earlier, later and disappearing hits, even after row permutations',()=>{
  const day=(n:number)=>new Date(Date.UTC(2024,1,1+n)).toISOString().slice(0,10);
  const a={start:day(0),end:day(20)},b={start:day(21),end:day(24)};
  const prior=Array.from({length:21},(_,i)=>[50,125,125][Math.floor(i/7)]!);
  for(const pattern of [[84,100,100,100],[85,10,90,90],[85,85,85,85],[83,84,79,35]]){
    const series=[...prior,...pattern].map((units_sold,i)=>({date:day(i),units_sold,metricStates:{units_sold:'ok'}}));
    const r=compare({baseline:a,anomaly:b,series});
    assert.ok(r.changes.length);
    assert.equal(r.decidedByFirst,false);
    const ordered=r.changes.map((c:any)=>c.excluded);
    assert.deepEqual(ordered,ordered.toSorted());
    assert.deepEqual(onsetSensitivity(a,b,series.toReversed()),r);
  }
});
test('R267: a report with different dated evidence never shows a second date as the original',()=>{
  const panel={hidden:false,open:true,replaceChildren(){}};
  const row=[...generate(4)].find(r=>indexed(r.baseline,r.anomaly,r.series)!.changes.length)!;
  const run={caseId:'one',outcome:'uncertain',sensitivity:{triggered:true},baselineWindow:row.baseline,anomalyWindow:row.anomaly};
  renderOnsetReview(panel,{run,series:row.series,evidence:[{caseId:'one',salesDropDay:'1999-01-01'}]});
  assert.equal(panel.hidden,true);
  assert.equal(panel.open,false);
});
