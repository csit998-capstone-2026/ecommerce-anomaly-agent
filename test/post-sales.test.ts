import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateSales} from '../src/algorithms/sales-screen.ts';
import {recheckPeriod,reference,reviewSales} from '../scripts/recheck/sales.js';

const shift=(s:string,i:number)=>new Date(Date.parse(s)+86400000*i).toISOString().slice(0,10);
const times=(n:number,v:number)=>Array(n).fill(v);
const week=(n=100)=>times(7,n);
const monday='2024-01-29';
function earlier(b=week(),a=week(65),day=monday){
  const scope={baselineWindow:{start:day,end:shift(day,b.length-1)},
    anomalyWindow:{start:shift(day,b.length),end:shift(day,b.length+a.length-1)},storeId:'s',skuId:'01',caseId:'c'};
  const observations=[...b,...a].map((value,i)=>{
    const date=shift(day,i);
    return {caseId:'c',storeId:'s',skuId:'01',metric:'units_sold',unit:'items',value,status:'ok',
      source:'s',sourceUpdatedAt:date+'T12:00:00Z',fetchedAt:date+'T12:01:00Z',observedDate:date};
  });
  const {summary}=evaluateSales(scope as any,observations as any);
  return {runId:'r',inputVersion:'v',outcome:'uncertain',synthetic:true,diagnosisCase:scope,observations,salesSummary:summary};
}
function check(values:(number|null)[],raw=earlier(),skip=0,through=13){
  const ref=reference(raw),first=shift(ref.first,skip);
  const days=new Map(values.map((y,i)=>[shift(first,i),y]));
  return reviewSales(ref,days,first,shift(first,through),shift(first,14));
}
test('W01: only comparable whole weeks with the original drop enter follow-up',()=>{
  assert.equal(reference(earlier(week(),week(90))).total,700n);
  assert.throws(()=>reference(earlier(week(),week(91))),/10%/);
  assert.throws(()=>reference(earlier(week(0),week(0))),/对照/);
  assert.throws(()=>reference(earlier([...week(),80])),/整周/);
  assert.throws(()=>reference(earlier(times(63,100))),/整周/);
  const raw=earlier(); raw.salesSummary.baselineDailyAverage=110;
  assert.throws(()=>reference(raw),/摘要/);
  raw.salesSummary.baselineDailyAverage=100;
  raw.observations.push({...raw.observations[0]!});
  assert.equal(reference(raw).total,700n);
  raw.observations.at(-1)!.value--;
  assert.throws(()=>reference(raw),/冲突/);
});
test('W01: old day, old identity, wrong unit or non-integer must not sneak in',()=>{
  for(const patch of [{status:'missing'},{unit:'orders'},{observedDate:'2024-02-31'},{observedDate:'2010-01-01'},
    {value:1.2},{value:null},{value:-1},{value:9007199254740992},{skuId:'1'},{caseId:'d'},{storeId:'t'},
    {sourceUpdatedAt:'2020-01-01T01:00:00Z'},{sourceUpdatedAt:null},{fetchedAt:'2024-01-29T09:00:00Z'}]){
    const raw=earlier();Object.assign(raw.observations[0]!,patch);
    assert.throws(()=>reference(raw));
  }
  const raw=earlier();
  raw.observations.pop();assert.throws(()=>reference(raw),/2024-02-11/);
});
test('W02: start means a calendar start, not the first available non-empty day',()=>{
  const q=reference(earlier());
  assert.equal(q.first,'2024-02-12');
  assert.deepEqual(recheckPeriod(q,'2024-02-29'),{start:'2024-02-29',end:'2024-03-13',skipped:17});
  assert.deepEqual(recheckPeriod(q,'2024-12-24'),{start:'2024-12-24',end:'2025-01-06',skipped:316});
  for(const v of ['2024-02-11','2024-02-31','2024-04-12T03:30:00Z','9999-12-19','2024-2-19',''])
    assert.throws(()=>recheckPeriod(q,v));
  const days=new Map();
  assert.throws(()=>reviewSales(q,days,q.first,'2024-02-25','2024-02-25'),/昨天/);
  assert.throws(()=>reviewSales(q,days,q.first,'2024-02-10','2024-03-02'),/起日/);
});
test('W03: an exact 10% decline needs one more unit, never use rounded averages',()=>{
  const r=check([...week(90),...week(90)]);
  assert.equal(r.status,'below');
  assert.equal(r.weeks[0].needed,1n);
  const high=8_000_000_000_000_000;
  const exact=7_200_000_000_000_000;
  const s=check([...week(exact),exact+1,...times(6,exact)],earlier(week(high),week(2)));
  assert.equal(s.weeks[0].crossed,false);
  assert.equal(s.weeks[1].crossed,true);
  assert.equal(s.weeks[1].needed,0n);
  assert.deepEqual(s.weeks[1].flips,['2024-02-19']);
  assert.equal(s.status,'later');
});
test('W04: distinguish a spike, a relapse, a late return and two weeks over the line',()=>{
  const spike=[160,...times(6,80)];
  const r=check([...spike,...week(95)]);
  assert.equal(r.status,'fragile');
  assert.deepEqual(r.weeks[0].flips,['2024-02-12']);
  assert.deepEqual(r.weeks[1].flips,[]);
  assert.equal(r.total,1305n);
  assert.equal(check([...week(120),...week(85)]).status,'relapse');
  assert.equal(check([...week(0),...week(95)]).status,'later');
  assert.equal(check(times(14,91)).status,'steady');
});
test('W04: remove the matching weekday from every reference week, not the largest sales day',()=>{
  const b=[...week(100),...week(98)]; b[1]=b[8]=280;
  const r=check([261,90,90,90,90,90,95,...week(150)],earlier(b),1);
  assert.equal(r.weeks[0].days[0].base,560n);
  assert.equal(r.weeks[0].days[6].base,198n);
  assert.equal(r.weeks[0].days[0].day,'2024-02-20');
  assert.deepEqual(r.weeks[0].flips,[]);
});
test('W05: a missing day or a future sale is never converted to a zero',()=>{
  const partial=check([...week(0),...week(150)],earlier(),0,10);
  assert.equal(partial.status,'waiting');
  assert.equal(partial.weeks[0].total,0n);
  assert.equal(partial.weeks[1].total,null);
  assert.equal(partial.total,null);
  assert.deepEqual(partial.weeks[1].unsettled,['2024-02-23','2024-02-24','2024-02-25']);
  const gap=check([null,...times(12,120)]);
  assert.deepEqual(gap.weeks[0].missing,['2024-02-12']);
  assert.deepEqual(gap.weeks[1].missing,['2024-02-25']);
  assert.equal(gap.weeks[0].crossed,null);
  assert.equal(check(times(14,5),earlier([0,0,30,0,0,0,0],week(2))).status,'limited');
});

test('W01: a clock rolling 24:00 into the next day cannot repair a stale reference',()=>{
  const raw=earlier();
  raw.observations[0]!.sourceUpdatedAt='2024-01-28T24:00:00Z';
  assert.throws(()=>reference(raw),/过期/);
});
test('W03/W04: reconstruct every leave-day-out ratio directly for 448 shifted calendar layouts',()=>{
  let seed=33;
  const draw=(n:number)=>(seed=Math.imul(1664525,seed)+1013904223>>>0)%n;
  for(let w=1;w<=8;w++)for(let skip=0;skip<7;skip++)for(let i=0;i<8;i++){
    const b=Array.from({length:w*7},()=>draw(60));
    const values=Array.from({length:14},()=>draw(60));
    const r=check(values,earlier(b,times(7*(1+i),0)),skip);
    for(let j=0;j<2;j++)for(let k=0;k<7;k++){
      const expect=values.slice(j*7,j*7+7).filter((_,v)=>v!==k).reduce((n,x)=>n+x);
      const matching=b.filter((_,v)=>v%7===(k+skip)%7).reduce((n,x)=>n+x);
      const base=b.reduce((n,x)=>n+x)-matching;
      const answer=r.weeks[j]!.days[k]!;
      assert.equal(answer.base,BigInt(matching));
      assert.equal(answer.without,base===0?null:expect*10*w>9*base);
    }
  }
});
