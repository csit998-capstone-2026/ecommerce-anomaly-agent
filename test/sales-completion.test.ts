import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import type {BusinessDataset} from '../src/data/json-tools.ts';
import {completionBoundary,planSalesChecks,readCalendar,type Period} from '../src/runtime/sales-completion.ts';

const example=():BusinessDataset=>JSON.parse(readFileSync('data/rehearsal/weekday.json','utf8'));
const period=(units:number,days:number,missing:number):Period=>({units:BigInt(units),days,missing});

test('R135: the operator needs a combined count of 151, not two imputed values',()=>{
  const d=example();
  const r=planSalesChecks(d)!;
  assert.deepEqual(r.boundary,{status:'open',side:'anomaly',pivot:'151',final:null});
  assert.deepEqual(r.missing,{baseline:0,anomaly:2});
  assert.equal(r.rawTriggered,true);
  assert.equal(r.next,'2026-01-31');
  assert.doesNotMatch(JSON.stringify(r),/median|estimate|customer|caseId|observations/);
  const ref=d.observations.find(r=>r.metric==='units_sold'&&r.observedDate==='2026-01-24')!;
  const one={...ref,observedDate:'2026-01-31',value:150};
  d.observations.push(one);
  assert.equal(planSalesChecks(d)!.boundary.pivot,'1');
  one.value=151;
  const result=planSalesChecks(d)!;
  assert.equal(result.next,null);
  assert.equal(result.boundary.status,'certain');
  assert.equal(result.boundary.final,false);
  d.observations.push({...one,observedDate:'2026-02-01',value:0});
  assert.equal(planSalesChecks(d),null);
});
test('R135/138: identical values, stale duplicates, other subjects and unrelated records cannot alter the plan',()=>{
  const d=example(),before=planSalesChecks(d);
  const first=d.observations.find(r=>r.metric==='units_sold')!;
  const wrong={...first,value:981233};
  d.observations.push({...first},{...wrong,caseId:'other'},{...wrong,storeId:'other'},
    {...wrong,skuId:'other'},{...wrong,sourceUpdatedAt:'2001-02-03T03:00:00Z'},
    {...wrong,status:'missing',value:null},{...wrong,observedDate:'2025-12-03'});
  d.observations.reverse();
  assert.deepEqual(planSalesChecks(d),before);
  d.observations.push(wrong);
  assert.equal(planSalesChecks(d),null);
  const noBase=example();
  for(const r of noBase.observations)if(r.metric==='units_sold'&&r.observedDate<='2026-01-18')r.value=0;
  assert.equal(planSalesChecks(noBase),null);
  const sparse=example();
  sparse.observations=sparse.observations.filter(r=>r.observedDate>'2026-01-13');
  assert.equal(planSalesChecks(sparse),null);
  assert.equal(planSalesChecks(example(),.15),null);
  const long=example();long.diagnosisCase.baselineWindow.start='2020-01-01';
  assert.equal(readCalendar(long),null);
});

test('R136/139: enumerate all 31,200 small calendar problems by testing each extra item independently',()=>{
  let count=0;
  for(let b=2;b<=5;b++)for(let a=2;a<=5;a++)for(let B=1;B<=25;B++)for(let A=0;A<=25;A++){
    const mark=(x:number,y:number)=>10*(A+y)*b<=9*(B+x)*a;
    for(const [prior,recent] of [[1,0],[0,1],[1,1]]){
      const r=completionBoundary(period(B,b,prior),period(A,a,recent));
      if(prior*recent){
        assert.deepEqual(r,{status:'both',side:null,pivot:null,final:null});
        assert.equal(mark(100,0),true);assert.equal(mark(0,100),false);
      }else{
        let limit=0;
        while(limit<100&&mark(prior*limit,recent*limit)!==Boolean(prior))limit++;
        assert.ok(limit<100);
        if(!limit)assert.deepEqual(r,{status:'certain',side:null,pivot:null,final:mark(0,0)});
        else{
          assert.equal(r.pivot,String(limit));
          assert.equal(r.side,prior?'baseline':'anomaly');
          assert.equal(r.final,null);
          assert.equal(r.status,'open');
        }
      }
      count++;
    }
  }
  assert.equal(count,31200);
});

test('R136: aggregate thresholds do not round near MAX_SAFE_INTEGER or when periods differ',()=>{
  const m=BigInt(Number.MAX_SAFE_INTEGER);
  const r=completionBoundary({units:m*10n,days:10,missing:0},{units:0n,days:20,missing:10});
  assert.equal(r.pivot,String(m*18n+1n));
  assert.equal(completionBoundary(period(40,4,0),period(9,2,1)).pivot,'10');
  assert.equal(completionBoundary(period(14,3,1),period(15,3,0)).pivot,'3');
});

test('R137: only the order can respond to a change in weekday distribution, never the boundary',()=>{
  const d=example();
  const except=new Set(['2026-01-05','2026-01-17']);
  d.observations=d.observations.filter(r=>!except.has(r.observedDate));
  const initial=planSalesChecks(d)!;
  assert.equal(initial.boundary.status,'both');
  const groups=readCalendar(d)!;
  assert.deepEqual(groups.baseline.order.map(t=>t.date),['2026-01-17','2026-01-05']);
  assert.equal(groups.baseline.missing,2);
  assert.equal(groups.anomaly.order.length,2);
  const dates=new Set([...groups.baseline.order,...groups.anomaly.order].map(x=>x.date));
  assert.ok(dates.has(initial.next!));
  for(const r of d.observations)if(r.metric==='units_sold'){
    if(r.observedDate==='2026-01-12')r.value=100;
    if(r.observedDate==='2026-01-10')r.value=10;
  }
  assert.deepEqual(readCalendar(d)!.baseline.order.map(t=>t.date),['2026-01-05','2026-01-17']);
  assert.deepEqual(planSalesChecks(d)!.boundary,initial.boundary);
});
