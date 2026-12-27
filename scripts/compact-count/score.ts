import assert from 'node:assert/strict';
import {reportChunks,selectReportContext} from '../../src/algorithms/report-budget.ts';
import {estimateTokensHeuristic,type ContextSelection} from '../../src/algorithms/context-budget.ts';
import type {DiagnosisReport} from '../../src/agent/diagnose.ts';
import type {Evidence,Cause} from '../../src/domain/contracts.ts';
import {counters,byteCost} from './counter.js';
import type {compileTable} from './table.ts';

export type Count=(text:string)=>number;
export type Table=Awaited<ReturnType<typeof compileTable>>;
export const variants=['original','short','long','mixed'] as const;
export const methods=['density','reserve','calibrated','bytes','sentence','numbers','compact','counted'] as const;
export type Variant=typeof variants[number];
export type Method=typeof methods[number];
type Scope={facts:Evidence[],focus:{lead?:Cause,later?:Cause}};
const boundaries=[16,32,64,128,256,Infinity];
const bin=(v:number)=>boundaries.findIndex(limit=>v<=limit);
const valid=(n:number,max:number)=>Number.isSafeInteger(n)&&n>0&&n<=max;
export function calibrate(texts:Iterable<string>,real:Count){
  const rows=boundaries.map(()=>({numerator:1,denominator:1,seen:0}));
  for(const text of texts){
    const n=estimateTokensHeuristic(text),p=real(text);
    assert.ok(n>0&&valid(p,byteCost(text)));
    const slot=rows[bin(n)]!;
    if(p*slot.denominator>n*slot.numerator){slot.numerator=p;slot.denominator=n}
    slot.seen++;
  }
  return rows;
}
export type Model=ReturnType<typeof calibrate>;
export function chargeFor(rows:Model):Count{
  assert.equal(rows.length,boundaries.length);
  for(const {numerator,denominator,seen} of rows)
    assert.ok(Number.isSafeInteger(seen)&&seen>=0&&valid(denominator,numerator)&&Number.isSafeInteger(numerator));
  return text=>{
    const n=estimateTokensHeuristic(text),row=rows[bin(n)]!,bytes=byteCost(text);
    return row.seen?Math.min(bytes,Math.ceil(n*row.numerator/row.denominator)):bytes;
  };
}
export function optionsFor(table:Table,model:Model,exact:Count):Record<Method,Count>{
  return {...counters(table),density:estimateTokensHeuristic,
    reserve:s=>Math.ceil(estimateTokensHeuristic(s)*5/4),calibrated:chargeFor(model),counted:exact};
}
export function scopeFor(r:DiagnosisReport,mode:Variant):Scope{
  assert.ok(variants.includes(mode));
  const focus={lead:r.ranking[0]?.cause,later:r.verification.laterCause};
  const keys=new Set(r.context.items.map(x=>x.id));
  const known=r.evidence.filter(e=>keys.has(e.evidenceId));
  assert.ok(keys.size===r.context.items.length&&keys.size===known.length);
  if(r.verification.screening)return {facts:[],focus};
  const ids=new Map(r.observations.map((x,i)=>[x.observationId,i+1]));
  assert.equal(ids.size,r.observations.length);
  const replace=(id:string)=>{
    const n=ids.get(id);assert.ok(n!==undefined);
    if(mode==='short')return 'row-'+n;
    if(mode==='long')return 'commerce-Observation-0123456789abcdef-'+String(n).padStart(6,'0');
    if(mode==='mixed')return '日报📦：第'+n+'行';
    return id;
  };
  return {facts:known.map(e=>({...e,observationIds:e.observationIds.map(replace)})),focus};
}
export function costs(scope:Scope,options:Record<Method,Count>){
  const texts=new Set(reportChunks(scope.facts).flatMap(x=>[x.summaryText,x.fullText]));
  const result={} as Record<Method,Count>;
  for(const k of methods){
    const map=new Map([...texts].map(s=>[s,options[k](s)]));
    result[k]=s=>{const n=map.get(s);assert.ok(n&&Number.isSafeInteger(n)&&n>=1);return n};
  }
  return result;
}
export function eligible({facts,focus}:Scope,actual:Count){
  const support=facts.filter(x=>x.polarity==='supports'&&x.cause===focus.lead);
  const against=facts.filter(x=>x.polarity==='contradicts');
  const possible=support.length>0&&against.length>0;
  const min=(v:Evidence[])=>Math.min(...v.map(x=>actual(x.explanation)));
  return {present:Number(facts.length>0),dual:Number(possible),minimum:possible?min(support)+min(against):null};
}
export function choice({facts,focus}:Scope,limit:number,price:Count){
  return selectReportContext(facts,focus,limit,price);
}

export function measure(scope:Scope,result:ContextSelection,limit:number,price:Count,ref:Count){
  const pool=new Map(reportChunks(scope.facts).map(x=>[x.id,x]));
  assert.equal(pool.size,scope.facts.length);
  let actual=0,charge=0,full=0;
  const selected=new Set<string>();
  for(const x of result.items){
    const fact=pool.get(x.id);
    assert.ok(fact&&pool.delete(x.id));
    assert.ok(x.mode==='summary'||x.mode==='full');
    assert.equal(x.text,x.mode==='summary'?fact.summaryText:fact.fullText);
    assert.equal(x.category,fact.category);assert.equal(x.estimatedTokens,price(x.text));
    const count=ref(x.text);
    assert.ok(valid(x.estimatedTokens,Number.MAX_SAFE_INTEGER)&&valid(count,byteCost(x.text)));
    actual+=count;charge+=x.estimatedTokens;full+=Number(x.mode==='full');selected.add(x.id);
  }
  for(const id of result.omittedIds)assert.ok(pool.delete(id));
  assert.equal(pool.size,0);assert.equal(charge,result.estimatedTokens);assert.ok(charge<=limit);
  const overBy=Math.max(0,actual-limit),overflow=Number(overBy>0);
  const delivered=overflow?[]:scope.facts.filter(x=>selected.has(x.evidenceId));
  const lead=Number(delivered.some(x=>x.cause===scope.focus.lead&&x.polarity==='supports'));
  const counter=Number(delivered.some(x=>x.polarity==='contradicts'));
  return {overflow,overBy,empty:Number(!selected.size),actual,charge,
    validItems:delivered.length,validFull:overflow?0:full,both:lead*counter,lead,counter};
}
