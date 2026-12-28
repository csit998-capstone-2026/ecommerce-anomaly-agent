import {test} from 'node:test';
import assert from 'node:assert/strict';
import {visitorSheet} from '../web/review-sheet.js';

const date=(n:number,start='2024-02-20')=>new Date(Date.parse(start)+86400000*n).toISOString().slice(0,10);
const observed=[80,101,115,0,40,81,210];
const common=['units_sold','visitors','stock_on_hand'];
function sample(start='2024-02-20'){
  const series=Array.from({length:21},(_,i)=>{
    const visitors=i<14?(i<7?100:101):observed[i-14]!;
    const stock_on_hand=i===18||i===20?0:190;
    const units_sold=i<14?15:stock_on_hand===0?0:Math.floor(visitors/10);
    return {date:date(i,start),visitors,units_sold,stock_on_hand,
      metricStates:{units_sold:'ok',visitors:'ok',stock_on_hand:'ok'}};
  });
  return {series,run:{baselineWindow:{start:date(0,start),end:date(13,start)},
    anomalyWindow:{start:date(14,start),end:date(20,start)},queriedMetrics:common.slice()}};
}

test('R520–525: round the same-weekday mean first, exclude two unavailable days and keep the whole-period gap separate',()=>{
  const b=sample(),copy=structuredClone(b);
  const values=[25,50,75,100].map(level=>visitorSheet(b,level));
  assert.deepEqual(values.map(r=>r.status),['ready','ready','ready','ready']);
  assert.deepEqual(values.map(r=>r.additions),[35,72,107,142]);
  const full=values[3]!;
  assert.deepEqual([full.beforeDays,full.afterDays,full.tradingDays,full.closedDays],[14,7,5,2]);
  assert.deepEqual([full.visitors,full.units,full.allVisitors,full.gap],[377,37,627,68]);
  assert.deepEqual(full.days.map((r:any)=>r.delta),[21,0,0,101,0,20,0]);
  assert.deepEqual(full.days.map((r:any)=>r.date),b.series.slice(14).map(x=>x.date));
  assert.ok(full.days.every((r:any)=>r.target===101));
  assert.equal(full.days[4].closed,true);
  assert.ok(Math.abs(full.estimate-37*142/377)<1e-10);
  assert.ok(Math.abs(full.remaining+full.estimate-full.gap)<1e-10);
  assert.equal(full.days[3].visitors,0);
  assert.deepEqual(b,copy);
  assert.equal(visitorSheet(sample('2023-12-20')).status,'ready');
});
test('R521–522: no number appears when a snapshot is missing, mixed, contradictory or out of range',()=>{
  const bad:Record<string,(d:any)=>void>={
    partial:x=>x.series[1].metricStates.visitors='partial',
    stale:x=>x.series[18].metricStates.stock_on_hand='stale',
    missing:x=>x.series[12].metricStates.units_sold='missing',
    conflict:x=>x.series[8].metricStates.visitors='conflict',
    mixed:x=>x.series[14].metricStates.units_sold='partial_stale',
    omitted:x=>x.series.pop(),repeated:x=>x.series.push(x.series[0]),
    oneDay:x=>x.run.anomalyWindow.end=x.run.anomalyWindow.start,
    overlap:x=>x.run.baselineWindow.end=x.run.anomalyWindow.end,
    invalid:x=>x.series[10].date='2024-02-30',
    out:x=>x.series[10].date='2024-03-11', negative:x=>x.series[4].units_sold=-1,
    fractional:x=>x.series[5].stock_on_hand=12.5, zeroVisits:x=>x.series[12].visitors=0,
    reporting:x=>x.series[17].units_sold=1, outButSold:x=>x.series[18].units_sold=1,
    noBaseline:x=>x.series[9].stock_on_hand=x.series[9].units_sold=0,
    thin:x=>x.series.slice(14,18).forEach((s:any)=>s.units_sold=s.stock_on_hand=0),
    denominator:x=>x.series.slice(14).forEach((s:any)=>s.visitors=s.units_sold=0),
    exceeded:x=>x.series[3].visitors=Number.MAX_SAFE_INTEGER,
    huge:x=>x.series.forEach((s:any,i:number)=>{s.units_sold=i<14?1e14:s.units_sold;s.visitors=i<14?1e14:s.visitors}),
    notDown:x=>x.series[15].units_sold=104,
    noDelta:x=>x.series.slice(14).forEach((s:any)=>s.visitors=150),
  };
  for(const [key,mutate] of Object.entries(bad)){
    const d=sample();mutate(d);const view=visitorSheet(d);
    assert.notEqual(view.status,'ready',key);
    assert.equal(Object.hasOwn(view,'estimate'),false,key);
  }
  for(const k of common){
    const d=sample();d.run.queriedMetrics=common.filter(m=>m!==k);
    const r=visitorSheet(d);
    assert.deepEqual(r,{status:'not_read',metric:k});
  }
  for(const n of [0,10,33,125,NaN,null,'50'])assert.equal(visitorSheet(sample(),n).status,'range');
});

test('R525–530: do not clip a large estimate to the total decline or lose days at year boundaries',()=>{
  const x=sample('2025-12-27');
  for(const r of x.series.slice(0,14))r.units_sold=6;
  const full=visitorSheet(x);
  assert.equal(full.status,'ready');
  assert.equal(full.gap,5);
  assert.ok(full.remaining<0&&full.estimate>full.gap);
  const v=sample();v.series[0]!.stock_on_hand=0;
  assert.equal(visitorSheet(v).status,'stock_sales');
  const shifted=sample();
  shifted.run.baselineWindow.start=shifted.series[7]!.date;shifted.series.splice(0,7);
  assert.equal(visitorSheet(shifted).status,'ready');
});

test('R538,R541: compare every rounded daily quantity with an independent weekday calculation, preserving input order',()=>{
  for(let n=0;n<84;n++){
    const d=sample(date(n,'2023-12-14'));
    for(let i=0;i<14;i++)d.series[i]!.visitors=60+(n*47+i*23)%101;
    const level=[25,50,75,100][n%4]!,report=visitorSheet(d,level);
    assert.equal(report.status,'ready');
    const want=observed.map((v,i)=>{
      if(!d.series[i+14]!.stock_on_hand)return 0;
      const average=(d.series[i]!.visitors+d.series[i+7]!.visitors)/2;
      return Math.round(Math.max(0,Math.round(average)-v)*level/100);
    });
    assert.deepEqual(report.days.map((x:any)=>x.delta),want);
    assert.equal(report.additions,want.reduce((a,b)=>a+b,0));
    const reverse=structuredClone(d);reverse.series.reverse();
    for(const r of reverse.series)Object.assign(r,{price:555,promotion_active:0});
    assert.deepEqual(visitorSheet(reverse,level),report);
  }
});
