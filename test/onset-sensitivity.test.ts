import assert from 'node:assert/strict';
import {test} from 'node:test';
import {onsetSensitivity} from '../web/business-view.js';
import {challenge} from '../scripts/operator-corpus.ts';
import {dailyProjection} from '../src/runtime/measurements.ts';

const date=(index:number)=>new Date(Date.UTC(2024,1,15+index)).toISOString().slice(0,10);
function sample(before:number[],now:number[]){
  const baseline={start:date(0),end:date(before.length-1)},anomaly={start:date(before.length),end:date(before.length+now.length-1)};
  const rows=[...before,...now].map((n,i)=>({date:date(i),units_sold:n,metricStates:{units_sold:'ok'}}));
  return [baseline,anomaly,rows] as const;
}

test('R246–248: one baseline Friday can advance the first sale drop; the reference period itself is unchanged',()=>{
  const {input}=Array.from(challenge('confirmation')).find(p=>p.label.profile===3&&p.label.scenario==='traffic')!;
  const {baselineWindow,anomalyWindow}=input.diagnosisCase;
  const {series}=dailyProjection(input.observations),copy=structuredClone(series);
  const review=onsetSensitivity(baselineWindow,anomalyWindow,series);
  assert.ok(review?.compatible);
  assert.equal(review.original,'2025-01-24');
  assert.equal(review.checked,24);
  assert.deepEqual(review.changes,[{excluded:'2025-01-10',count:406,after:'2025-01-25',tested:'2025-01-24',
    sold:336,beforeLimit:336,afterLimit:332}]);
  assert.deepEqual(onsetSensitivity(baselineWindow,anomalyWindow,series.toReversed()),review);
  assert.deepEqual(series,copy);
});

test('R247–249: strict 85 percent, leap day, no trigger, disappearing and earlier days, large integers',()=>{
  const flat=Array(14).fill(100);
  const v=onsetSensitivity(...sample(flat,[85,84,84,0]));
  assert.equal(date(14),'2024-02-29');
  assert.equal(v.original,'2024-03-01');
  assert.deepEqual(v.changes,[]);
  assert.equal(onsetSensitivity(...sample(flat,[85,99,100])).original,null);
  assert.equal(onsetSensitivity(...sample(flat,[0,0])).original,date(14));
  assert.equal(onsetSensitivity(...sample(Array(21).fill(0),[0])).original,null);
  const uneven=[...flat];uneven[0]=70;uneven[7]=130;
  const flip=onsetSensitivity(...sample(uneven,[80]));
  assert.deepEqual(flip.changes,[{excluded:date(7),count:130,after:null,tested:date(14),sold:80,beforeLimit:84,afterLimit:59}]);
  const advance=onsetSensitivity(...sample(uneven,[85,30]));
  assert.equal(advance.original,date(15));
  assert.equal(advance.changes[0].after,date(14));
  assert.equal(advance.changes[0].tested,date(14));
  const top=Math.floor(Number.MAX_SAFE_INTEGER/20);
  assert.equal(onsetSensitivity(...sample(Array(49).fill(20*top),[17*top,17*top-1])).original,date(50));
});

test('R247: do not substitute absent, stale, conflicting or partial figures, or combine duplicate dates',()=>{
  const [a,b,rows]=sample(Array(14).fill(100),[0,0,100]);
  for(const invalid of [null,undefined,[],[...rows,rows[0]],rows.slice(1),[...rows.slice(0,-1),{...rows.at(-1),date:'2024-02-31'}],
    ...[null,NaN,1.5,-1,Infinity,Number.MAX_SAFE_INTEGER+1].map(units_sold=>[{...rows[0],units_sold},...rows.slice(1)]),
    ...['stale','partial','partial_stale','missing','conflict','error','other'].map(units_sold=>
      [{...rows[0],metricStates:{units_sold}},...rows.slice(1)])]){
    assert.equal(onsetSensitivity(a,b,invalid),null);
  }
  for(const bad of [null,{start:'',end:a.end},{...a,end:b.start},{...a,start:'2024-02-31'}])
    assert.equal(onsetSensitivity(bad,b,rows),null);
  assert.equal(onsetSensitivity(...sample(Array(13).fill(100),[60,30])),null);
});
