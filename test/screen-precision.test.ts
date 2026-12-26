import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFixture,queryFixtureMetric } from '../src/data/fixtures.ts';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { summarizeSales } from '../src/algorithms/verification.ts';

const item=makeFixture('stockout',0);
const period=item.diagnosisCase;
const source=queryFixtureMetric(item,'units_sold').toSorted((a,b)=>a.observedDate.localeCompare(b.observedDate));
function scenario(before:number[],after:number[]){
  return source.map((r,i)=>({...r,value:(i<7?before[i]:after[i-7])!}));
}

test('R28: a weekly 10 to 9 edge case is exactly a 10% decline and cannot trigger an early normal exit',async()=>{
  const rows=scenario([2,2,2,1,1,1,1],[2,2,1,1,1,1,1]);
  const run=await diagnoseWithTools(period,{queryMetric:m=>m==='units_sold'?rows:queryFixtureMetric(item,m)});
  assert.equal(run.salesSummary.changeRatio,-.1);
  assert.notEqual(run.verification.screening?.outcome,'normal');
  assert.ok(run.queriedMetrics.length>2);
  const unequal=scenario([2,2,2,1,1,1,1],[2,2,1,1,1,1,1]).filter((_,i)=>![2,6,10,12,13].includes(i));
  const totals=summarizeSales(period,unequal);
  assert.deepEqual(totals,{baselineDays:5,anomalyDays:4,baselineDailyAverage:1.4,anomalyDailyAverage:1.5,
    changeRatio:1/14,gap:null});
});

test('R28: a one-item difference survives even when both displayed percentages would round to the threshold',async()=>{
  for(const [target,threshold] of [[.1,10],[.25,25],[.01,1],[.999,99.9]] as const){
    const before=8_000_000_000_000_000;
    const after=Number(BigInt(before)*BigInt(1000-Math.round(threshold*10))/1000n);
    for(const delta of [-1,0,1]){
      const rows=scenario([before,0,0,0,0,0,0],[after+delta,0,0,0,0,0,0]);
      const run=await diagnoseWithTools(period,{queryMetric:m=>m==='units_sold'?rows:queryFixtureMetric(item,m)},
        {minSalesDeclineRatio:target});
      assert.equal(run.verification.screening?.outcome==='normal',delta===1,String(target)+' / '+delta);
    }
  }
});
