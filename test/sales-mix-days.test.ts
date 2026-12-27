import {test} from 'node:test';
import assert from 'node:assert/strict';
import {salesMix} from '../web/evidence-reader.js';
import {dailyProjection} from '../src/runtime/measurements.ts';

const keys=['visitors','paid_orders','units_sold','stock_on_hand'];
const day=(i:number)=>new Date(Date.UTC(2026,0,5+i)).toISOString().slice(0,10);
const normal=[100,10,20,40];
function task(a:number[][],b:number[][]):any{
  const scope={caseId:'sample',storeId:'shop',skuId:'item'};
  const params={...scope,baselineWindow:{start:day(0),end:day(a.length-1)},
    anomalyWindow:{start:day(21),end:day(20+b.length)}};
  const observations=[a,b].flatMap((window,k)=>window.flatMap((counts,i)=>counts.map((value,m)=>{
    const d=day(k*21+i);
    return {...scope,observedDate:d,metric:keys[m],sourceUpdatedAt:d+'T05:00:00Z',observationId:d+'-'+m,status:'ok',value};
  })));
  const id={inputVersion:'4'.repeat(64),runId:'run-x'};
  const queriedMetrics=[...keys];
  const fixture={status:'completed',...scope,...id,
    report:{...id,diagnosisCase:params,queriedMetrics,observations},
    dashboard:{run:{...structuredClone(params),queriedMetrics:[...keys]},series:[]}};
  return sync(fixture);
}
function sync(t:any){
  t.dashboard.series=dailyProjection(t.report.observations).series;
  return t;
}
function full(n=7){return task(new Array(n).fill(normal),new Array(n).fill(normal))}
const pick=(t:any,i:number,key='units_sold')=>t.report.observations.find((o:any)=>o.observedDate===day(i)&&o.metric===key);

test('R362: refuse other versions, invalid date spans, unqueried counts, projection drift, broken or detached results',()=>{
  for(const edit of [
    (t:any)=>{t.report.inputVersion='a'.repeat(64)},(t:any)=>{t.report.runId='other'},
    (t:any)=>{t.dashboard.run.storeId='other'},(t:any)=>{t.report.diagnosisCase.skuId='other'},
    (t:any)=>{t.caseId='other'},(t:any)=>{t.status='running'},(t:any)=>{t.report=null},
    (t:any)=>{t.dashboard.run.queriedMetrics.reverse()},(t:any)=>{t.report.queriedMetrics.pop();t.dashboard.run.queriedMetrics.pop()},
    (t:any)=>{t.dashboard.series[0].units_sold++},(t:any)=>{t.dashboard.series.push(t.dashboard.series[0])},
    (t:any)=>{t.dashboard.series.pop()},(t:any)=>{t.report.observations[0].skuId='other'},
    (t:any)=>{t.dashboard.run.baselineWindow.end=day(1)},
    (t:any)=>{t.report.diagnosisCase.baselineWindow.start=t.dashboard.run.baselineWindow.start='2022-01-01'},
    (t:any)=>{t.report.diagnosisCase.baselineWindow.start=t.dashboard.run.baselineWindow.start='2025-13-01'},
    (t:any)=>{t.report.diagnosisCase.baselineWindow.end=t.dashboard.run.baselineWindow.end=day(21)},
  ]){
    const t=full();edit(t);
    assert.equal(salesMix(t),null,edit.toString());
  }
  for(const t of [{},null,undefined])assert.equal(salesMix(t),null);
});

test('R363: old, partial, conflicting, missing, and sold out are disjoint; both windows reconcile',()=>{
  const t=full(14);
  pick(t,21,'stock_on_hand').value=0;
  pick(t,21,'paid_orders').status='missing';
  const extra=(i:number,change:object)=>t.report.observations.push({...pick(t,i),observationId:'extra'+i,...change});
  extra(22,{sourceUpdatedAt:day(3)+'T00:00:00Z'});
  extra(23,{status:'error',value:null});
  extra(24,{value:13});
  pick(t,25,'visitors').sourceUpdatedAt=day(0)+'T00:00:00Z';
  extra(26,{});
  t.report.observations=t.report.observations.filter((v:any)=>v.observedDate!==day(27));
  const result=salesMix(sync(t));
  assert.equal(result.kind,'ready');
  assert.deepEqual([result.before.used,result.after.used,result.after.count],[14,8,14]);
  const excluded=result.after.excluded;
  assert.deepEqual(excluded.map((e:any)=>e.reason),['stock','data','data','data','data','data']);
  assert.deepEqual(excluded.map((e:any)=>e.date),[21,22,23,24,25,27].map(day));
  assert.equal(result.breakdown.measured,'160.00');
  t.report.observations.reverse();t.dashboard.series.reverse();
  assert.deepEqual(salesMix(t),result);
});

test('R364: keep zero-demand days, flag inconsistent counts, no estimate for too few days or zero totals',()=>{
  const t=task([normal,normal,normal,normal,normal,normal],[normal,[0,0,0,12],[50,0,0,5],[100,0,7,11],[0,1,2,10],[40,14,13,10]]);
  const r=salesMix(t);
  assert.equal(r.kind,'ready');
  assert.deepEqual([r.before.used,r.after.used],[3,3]);
  assert.deepEqual(r.after.excluded.map((v:any)=>v.reason),['counts','counts','counts']);
  assert.deepEqual(r.before.excluded.map((v:any)=>v.reason),['weekday','weekday','weekday']);
  assert.deepEqual([r.breakdown.parts[0].to,r.breakdown.parts[1].to,r.breakdown.measured],['150.00','6.67','20.00']);
  assert.equal(salesMix(full(1)).reason,'coverage');
  const a=task([normal,normal],[[12,0,0,20],[15,0,0,48]]);
  assert.equal(salesMix(a).reason,'empty');
  assert.equal(salesMix(a).breakdown,undefined);
  const b=full(7);
  for(let i=0;i<4;i++)pick(b,i,'stock_on_hand').value=0;
  const coverage=salesMix(sync(b));
  assert.equal(coverage.kind,'limited');
  assert.equal(coverage.reason,'coverage');
  assert.equal(coverage.breakdown,undefined);
  assert.deepEqual([coverage.before.used,coverage.after.used],[3,3]);
});

test('R365: not a mean of daily ratios; standardize jointly by observed weekdays and flag a direction reversal',()=>{
  const mon=[100,10,10,32],other=[10,1,1,50];
  const a=task([mon,...Array(6).fill(other),[1000,100,200,10]],[[400,20,50,32],[100,10,10,5],
    [20,2,5,5],[20,2,5,5],[20,2,5,5]]);
  const r=salesMix(a);
  assert.deepEqual([r.before.used,r.after.used],[6,5]);
  assert.equal(r.breakdown.standardized,'109.00');
  assert.equal(r.breakdown.measured,'75.00');
  assert.equal(r.breakdown.parts[0].from,'590.00');
  assert.equal(r.breakdown.parts[1].from,'10.00');
  assert.equal(r.breakdown.parts[2].from,'1.85');
  assert.deepEqual(r.weekdays[0],{day:1,baseDays:2,recentDays:1,base:['1100','110','210'],recent:['400','20','50']});
  assert.equal(r.diverges,false);
  const b=task([mon,other,other,other,other,other,other,mon],[[100,5,6,50],...Array(6).fill([10,1,2,50])]);
  // Daily 26/8 to 18/7 fell, but 16 to 18 for the same weekday composition increased.
  assert.equal(salesMix(b).diverges,true);
  pick(b,0,'units_sold').status='missing';
  const partial=salesMix(sync(b));
  assert.equal(partial.kind,'ready');
  assert.equal(partial.diverges,null);
});
