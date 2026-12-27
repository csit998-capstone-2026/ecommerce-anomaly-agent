import assert from 'node:assert/strict';
import type {BusinessDataset} from '../../src/data/json-tools.ts';
import {evaluateSales} from '../../src/algorithms/sales-screen.ts';
import {reference,reviewSales} from '../recheck/sales.js';
import {readLater} from '../recheck/files.js';

export const sum=(v:number[])=>v.reduce((a,b)=>a+b,0);
export type Phase='development'|'confirmation';
export type Type='ordinary'|'zero'|'main'|'sparse';
export const states=['steady','fragile','limited','later','relapse','below'] as const;
export type State=typeof states[number];
export function phases(phase:Phase){
  assert.ok(phase==='development'||phase==='confirmation');
  return phase==='development'?[0,1]:[2,3,4,5,6,7];
}
const start=Date.UTC(2015,2,2);
const periods=Array.from({length:8},(_,n)=>Object.freeze(Array.from({length:56},(_,d)=>
  new Date(start+(56*n+d)*86400000).toISOString().slice(0,10))));
export function timeline(n:number){
  assert.ok(Number.isInteger(n)&&n>=0&&n<8);
  return periods[n]!;
}
export const value=(v:number)=>Number.isSafeInteger(v)&&v>=0&&v<=1_000_000;
function verify(v:number[],n:number){
  assert.equal(v.length,n,'Wrong length for dated observations');
  for(const qty of v)assert.ok(value(qty),'Missing or invalid day');
}
// Timestamp of this historical extraction, not the shop's original update time.
const stamp='2026-12-27T17:40:16Z';
export function form(n:number,store:string,sku:string,v:number[]):BusinessDataset{
  verify(v,28);
  const days=timeline(n);
  const common={schemaVersion:1 as const,caseId:'retail-'+n+'-'+store+'-'+sku,skuId:sku,storeId:store};
  const window=(k:number)=>({start:days[k]!,end:days[k+13]!});
  return {synthetic:false,provenance:'M5 forecasting competition. Historical daily unit sales only. Time is the local snapshot.',
    diagnosisCase:{...common,baselineWindow:window(0),anomalyWindow:window(14)},
    observations:v.map((qty,i)=>({...common,observationId:common.caseId+'-'+i,observedDate:days[i]!,
      metric:'units_sold',value:qty,unit:'items',status:'ok',source:'retail-unit-sales',
      sourceUpdatedAt:stamp,fetchedAt:stamp}))};
}
export function asCsv(n:number,store:string,sku:string,v:number[]){
  verify(v,14);
  const days=timeline(n);
  return ['store_id,sku_id,date,units_sold',...v.map((q,i)=>[store,sku,days[28+i],q].join(','))].join('\n')+'\n';
}
export function screen(n:number,store:string,sku:string,raw:number[]){
  const {diagnosisCase,observations}=form(n,store,sku,raw);
  const {summary,triggered}=evaluateSales(diagnosisCase,observations);
  const base=raw.slice(0,14),B=sum(base),A=sum(raw.slice(14));
  assert.equal(triggered,B===0?null:10*A<=9*B);
  let type:Type='ordinary';
  if(B===0)type='zero';
  if(triggered)type=B>=14&&base.filter(x=>x>0).length>=7?'main':'sparse';
  // Batch evaluation uses only the minimal inputs of reference(). The HTTP
  // sub-study below independently verifies complete serialized reports.
  const ref=triggered?reference({diagnosisCase,observations,salesSummary:summary}):null;
  return {n,store,sku,type,B,base,ref};
}
export type Signal={sku:string;state:State;B:number;X:number;Y:number;median:boolean};
export function weekly(candidate:ReturnType<typeof screen>,observed:number[]):Signal{
  const {n,store,sku,ref,base,B}=candidate;
  if(!ref)throw Error('Follow-up requires a qualifying drop');
  const days=timeline(n);
  const csv=asCsv(n,store,sku,observed);
  const {counts}=readLater(csv,ref);
  const result=reviewSales(ref,counts,days[28],days[41],days[42]);
  const X=sum(observed.slice(0,7)),Y=sum(observed.slice(7));
  assert.equal(result.total,BigInt(X+Y));
  const margins=observed.map((qty,j)=>20*qty-9*(base[j%7]!+base[j%7+7]!)).sort((a,b)=>a-b);
  const median=margins[6]!+margins[7]!>0;
  assert.ok(states.includes(result.status));
  const [a,b]=result.weeks;
  assert.equal(a.crossed,20*X>9*B);assert.equal(b.crossed,20*Y>9*B);
  // Independent recomputation removes the actual rows. Never use report
  // totals in this check, or the subtraction shortcut of the browser.
  for(let k=0;k<7;k++){
    const remaining=sum(base.filter((_,i)=>i%7!==k));
    for(const [i,w] of [a,b].entries()){
      const retained=sum(observed.filter((_,j)=>Math.floor(j/7)===i&&j%7!==k));
      assert.equal(w.days[k].without,remaining===0?null:20*retained>9*remaining);
    }
  }
  return {sku,state:result.status,B,X,Y,median};
}
export function postOutcome(B:number,later:number[]){
  verify(later,14);
  const U=sum(later.slice(0,7)),V=sum(later.slice(7));
  return {both:20*U>9*B&&20*V>9*B,total:10*(U+V)>9*B};
}
