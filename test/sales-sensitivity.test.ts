import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeFixture,queryFixtureMetric} from '../src/data/fixtures.ts';
import {evaluateSales,salesSensitivity,itemBoundary} from '../src/algorithms/sales-screen.ts';

const fixture=makeFixture('stockout',0),scope=fixture.diagnosisCase;
const raw=queryFixtureMetric(fixture,'units_sold').toSorted((a,b)=>a.observedDate.localeCompare(b.observedDate));
const sample=(before:number[],after:number[])=>raw.map((r,i)=>({...r,value:i<7?before[i]!:after[i-7]!}));
const week=(value:number)=>Array(7).fill(value);

test('R28: boundary logic agrees with a separate rational comparison under different window lengths',()=>{
  for(const width of [1,3,7,14,31])for(const height of [1,2,5,7,17])for(const n of [1,7,30,50,100,129]){
    for(const t of [0,1,10,15,75,100]){
      const limit=itemBoundary(BigInt(n),width,height,t/100);
      const meets=(v:number)=>n*height>v*width&&(n*height-v*width)*100>=t*n*height;
      assert.equal(meets(Number(limit)),true);
      assert.equal(meets(Number(limit)+1),false);
    }
  }
  assert.equal(itemBoundary(100000000000000n,1,1,1e-12),99999999999900n);
  assert.throws(()=>itemBoundary(10n,0,1,.1));
  assert.throws(()=>itemBoundary(10n,7,7,Number.NaN));
});
test('R29: separate concentrated and broad drops, preserving measured zero and replica invariance',()=>{
  const base=sample(week(100),week(65));
  const uniform=salesSensitivity(scope,base)!;
  assert.equal(uniform.flipCount,0);
  assert.equal(uniform.level,'stable');
  assert.equal(uniform.changeNeeded,176);
  assert.equal(uniform.triggered,true);
  assert.equal(uniform.checked,14);
  assert.deepEqual(uniform.examples,[]);
  const spike=sample([250,...week(100).slice(1)],week(100));
  const outcome=salesSensitivity(scope,spike)!;
  assert.equal(outcome.level,'sensitive');
  assert.equal(outcome.flipCount,1);
  assert.equal(outcome.examples[0]?.date,scope.baselineWindow.start);
  assert.equal(outcome.examples[0]?.window,'baseline');
  assert.equal(outcome.examples[0]?.changeRatio,0);
  assert.equal(outcome.checked,14);
  assert.deepEqual(salesSensitivity(scope,spike.toReversed()),outcome);
  const copy={...spike[0]!,observationId:'copy',source:'other'};
  assert.deepEqual(salesSensitivity(scope,[...spike,copy]),outcome);
  assert.equal(salesSensitivity(scope,[...spike,{...copy,value:0}]),null);
  const oneDay=sample(week(10),[0,...week(10).slice(1)]);
  const d=salesSensitivity(scope,oneDay)!;
  assert.equal(d.flipCount,1);
  assert.equal(d.examples[0]!.date,scope.anomalyWindow.start);
  assert.equal(d.changeNeeded,4);
});

test('R29: excluded omissions never become votes and unavailable periods do not get an estimated margin',()=>{
  const base=sample(week(100),week(60));
  const half=base.slice(3,11);
  const d=salesSensitivity(scope,half)!;
  assert.equal(d.level,'limited');
  assert.equal(d.checked,0);
  assert.equal(d.unavailable,8);
  assert.equal(d.maxRatio,null);
  assert.equal(d.minRatio,null);
  assert.equal(salesSensitivity(scope,half.slice(1)),null);
  assert.equal(salesSensitivity(scope,sample(week(0),week(5))),null);
  assert.equal(salesSensitivity(scope,[]),null);
  const skipped=salesSensitivity(scope,sample([5,0,0,0,0,0,0],week(0)))!;
  assert.equal(skipped.unavailable,1);
  assert.equal(skipped.checked,13);
  assert.equal(skipped.level,'limited');
  const just=sample(week(100),week(90));
  assert.equal(salesSensitivity(scope,just)!.changeNeeded,1);
  const edge=sample(week(100),[91,...week(90).slice(1)]);
  assert.equal(salesSensitivity(scope,edge)!.changeNeeded,-1);
  assert.equal(evaluateSales(scope,edge).triggered,false);
  const partial=sample(week(10),week(7)).slice(1);
  partial[0]!.sourceUpdatedAt='2000-01-01T00:00:00Z';
  assert.equal(salesSensitivity(scope,partial)?.checked,12);
});
