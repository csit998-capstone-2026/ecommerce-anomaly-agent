import assert from 'node:assert/strict';
import {test} from 'node:test';
import {reviewWeekdays,weekdayQuestion} from '../src/runtime/weekday-review.ts';
import type {DiagnosisCase,Observation} from '../src/domain/contracts.ts';
import {evaluateSales} from '../src/algorithms/sales-screen.ts';

const date=(day:number)=>new Date(Date.UTC(2026,0,5+day)).toISOString().slice(0,10);
const scope:DiagnosisCase={caseId:'pair',storeId:'s',skuId:'i',schemaVersion:1,
  baselineWindow:{start:date(0),end:date(13)},anomalyWindow:{start:date(14),end:date(27)}};
type Pattern=(i:number)=>number|null;
const business=(b:Pattern,a:Pattern)=>{
  const rows:Observation[]=[];
  for(let i=0;i<28;i++){
    const value=i<14?b(i):a(i-14);
    if(value===null)continue;
    rows.push({caseId:'pair',storeId:'s',skuId:'i',schemaVersion:1,metric:'units_sold',unit:'items',
      source:'receipts',observedDate:date(i),status:'ok',value,observationId:'sale-'+i,
      sourceUpdatedAt:'2026-03-20T12:30:00Z',fetchedAt:'2026-03-20T12:35:00Z'});
  }
  return rows;
};
const weekends:Pattern=i=>i%7>=5?100:10;
const skewed=()=>business(weekends,i=>i>=12?null:weekends(i));
const hundred:Pattern=()=>100;
const mixed:Pattern=i=>i>=12?null:i%7>=5?60:100;
const close=(x:number,y:number)=>assert.ok(Math.abs(x-y)<1e-11,x+' vs '+y);

test('R109/R112: missing high-sales weekends change the recorded average without a within-weekday change',()=>{
  const rows=skewed(),before=structuredClone(rows);
  assert.equal(evaluateSales(scope,rows).triggered,true);
  const r=reviewWeekdays(scope,rows)!;
  assert.equal(r.level,'reversal');
  assert.equal(r.rawTriggered,true);
  assert.equal(r.changed,4);
  assert.equal(r.shared,7);
  assert.equal(r.thin,true);
  assert.deepEqual(r.excluded,[0,0]);
  assert.deepEqual(r.days.map(d=>d.label),['周一','周二','周三','周四','周五','周六','周日']);
  assert.deepEqual(r.days.map(d=>d.baselineDays),Array(7).fill(2));
  assert.deepEqual(r.days.map(d=>d.anomalyDays),[2,2,2,2,2,1,1]);
  assert.equal(r.alternatives.length,4);
  assert.ok(r.alternatives.every(x=>x.ratio===0&&!x.triggered));
  assert.match(r.headline,/星期/);
  assert.match(r.explanation,/4 种.*均|四种.*均/);
  assert.match(r.explanation,/一天|1 天/);
  assert.match(r.action,/缺.*日期|漏记|未记录|补齐/);
  assert.deepEqual(rows,before);
});
test('R110: partial common support is explicit. Never use a zero reference, missing or contradictory days as zero demand',()=>{
  const one=business(i=>i%7<4?10:null,i=>i%7>2?7:null);
  const invalid=reviewWeekdays(scope,one)!;
  assert.equal(invalid.level,'limited');
  assert.equal(invalid.shared,1);
  assert.equal(invalid.alternatives.length,0);
  assert.deepEqual(invalid.excluded,[6,6]);
  const zero=business(i=>i%7<4?0:100,i=>i%7<4?10:null);
  const z=reviewWeekdays(scope,zero)!;
  assert.equal(z.shared,4);
  assert.equal(z.level,'limited');
  assert.match(z.explanation,/零|为 0/);
  const few=business(i=>i<6?20:null,hundred);
  assert.equal(reviewWeekdays(scope,few),null);
  const full=business(hundred,hundred);
  assert.equal(reviewWeekdays(scope,[...full,{...full[0]!,observationId:'other',value:0}]),null);
  assert.equal(reviewWeekdays(scope,full.map(x=>({...x,sourceUpdatedAt:'2025-01-01T00:00:00Z'}))),null);
  const stable=reviewWeekdays(scope,full)!;
  assert.equal(stable.thin,false);
  assert.equal(stable.level,'stable');
  const noStock=reviewWeekdays(scope,business(hundred,()=>0))!;
  assert.ok(noStock.alternatives.every(m=>m.triggered&&m.ratio===-1));
});
test('R111: overlap and reference weights deliberately disagree. A single correction must not win by construction',()=>{
  const row=reviewWeekdays(scope,business(hundred,mixed))!;
  assert.equal(row.rawTriggered,false);
  assert.equal(row.level,'sensitive');
  assert.equal(row.changed,2);
  close(row.minimum!,-4/35);close(row.maximum!,-1/15);
  assert.deepEqual(row.alternatives.map(m=>m.key),['baseline','anomaly','equal','overlap']);
  assert.deepEqual(row.alternatives.map(m=>m.triggered),[true,false,true,false]);
  assert.ok(row.days.every(d=>d.baselineMean===100));
  assert.equal(row.days.at(-1)?.anomalyMean,60);
  const swap=reviewWeekdays(scope,business(mixed,hundred))!;
  for(const [i,j] of [[0,1],[1,0],[2,2],[3,3]] as const){
    close((1+row.alternatives[i]!.ratio)*(1+swap.alternatives[j]!.ratio),1);
  }
});
test('R111: classify exact boundaries before formatting, including one unit short of the threshold',()=>{
  const exact=reviewWeekdays(scope,business(()=>10000000,()=>9000000))!;
  assert.ok(exact.alternatives.every(r=>r.triggered));
  const short=reviewWeekdays(scope,business(()=>10000000,i=>i?9000000:9000001))!;
  assert.ok(short.alternatives.every(r=>!r.triggered&&!r.text.includes('下降 10.0%')));
  const flat=reviewWeekdays(scope,business(hundred,hundred),0)!;
  assert.equal(flat.rawTriggered,false);
  assert.ok(flat.alternatives.every(r=>!r.triggered));
  const small=reviewWeekdays(scope,business(hundred,()=>97),.03)!;
  assert.ok(small.alternatives.every(r=>r.triggered));
});
test('R109/R114: ignore stale or out-of-scope points. Identifiers, order, equal observations and multiples of a week do not matter',()=>{
  const rows=skewed(),expected=reviewWeekdays(scope,rows);
  const extras=[{...rows[0]!,caseId:'other',value:0},{...rows[1]!,storeId:'x',value:0},
    {...rows[1]!,metric:'visitors' as const,value:0},{...rows[0]!,observedDate:'2025-12-31',value:13},
    {...rows[0]!,skuId:'wrong',value:0},{...rows[0]!,sourceUpdatedAt:'2024-12-11T11:00:00Z',value:0}];
  assert.deepEqual(reviewWeekdays(scope,[...extras,...rows,...rows].toReversed()
    .map((r,i)=>({...r,observationId:'other-'+i}))),expected);
  function shift(d:string){return new Date(Date.parse(d)+14*86400000).toISOString().slice(0,10)}
  const shifted={...scope,baselineWindow:{start:date(14),end:date(27)},anomalyWindow:{start:date(28),end:date(41)}};
  assert.deepEqual(reviewWeekdays(shifted,rows.map(r=>({...r,observedDate:shift(r.observedDate)}))),expected);
});
test('R113: answer composition questions from the checked result, leave unrelated and write requests to their handlers',()=>{
  const r=reviewWeekdays(scope,skewed());
  const reply=weekdayQuestion(r,'按星期对比会影响销量判断吗？')!;
  assert.match(reply.answer,/星期/);
  assert.deepEqual(reply.referenceIds,[]);
  assert.match(weekdayQuestion(null,'星期结构影响判断吗？')!.answer,/无法|不可/);
  for(const q of ['为什么访客下降？','按星期直接给我降价','预测下周销量，按星期看','哪个原因更像？']){
    assert.equal(weekdayQuestion(r,q),undefined);
  }
});
