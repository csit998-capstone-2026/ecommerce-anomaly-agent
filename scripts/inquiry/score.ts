import assert from 'node:assert/strict';
import type {Cause} from '../../src/domain/contracts.ts';
import type {DiagnosisReport} from '../../src/agent/diagnose.ts';
import {answerFromReport} from '../../src/assistant/local-report.ts';
import {methods,questions,type Review,type Method} from './compare.ts';

// Independent interpretation of the six question cards. Do not derive expected coverage from the parser.
const topics:Cause[]=['traffic_decline','conversion_decline','stockout','price_or_promotion_change'];
const pairs=[[0,1],[0,2],[1,2],[0,3],[1,3],[2,3]];
const sum=(a:number,b:number)=>a+b;
function keyed<T>(f:(k:Method)=>T){
  return Object.fromEntries(methods.map(k=>[k,f(k)])) as Record<Method,T>;
}
function unique(values:string[]){
  assert.equal(new Set(values).size,values.length);
  return values.toSorted();
}

export function reviewScore(r:DiagnosisReport,v:Review,count:(s:string)=>number){
  const subjects=pairs[v.index]!.map(i=>topics[i]!);
  assert.deepEqual(questions[v.index]!.topics,subjects);
  const screened=!!r.verification.screening;
  assert.equal(v.screened,screened);
  const scope=new Set(screened?[]:r.context.items.map(x=>x.id));
  const active=r.evidence.filter(e=>scope.has(e.evidenceId));
  const relevance=active.filter(e=>subjects.includes(e.cause));
  assert.deepEqual(unique(v.visible),relevance.map(e=>e.evidenceId).sort());
  const byId=new Map(active.map(e=>[e.evidenceId,e]));
  function get(id:string){
    const e=byId.get(id);
    assert.ok(e&&e.caseId===r.diagnosisCase.caseId);
    return e;
  }
  const base=v.cells.general.refs;
  function floor(fixed:string[]){
    const held=fixed.map(get);
    let tokens=held.map(x=>count(x.explanation)).reduce(sum,0);
    for(const c of subjects){
      if(held.some(e=>e.cause===c))continue;
      const choices=relevance.filter(e=>e.cause===c);
      if(!choices.length)return null;
      tokens+=Math.min(...choices.map(e=>count(e.explanation)));
    }
    return Math.max(0,tokens-v.limit);
  }
  const min=floor([]),extra=floor(base);
  assert.equal(v.extra,extra);assert.equal(v.minimum,min);
  const cells=keyed(key=>{
    const {ids,tokens,refs,answer,missingOpposition}=v.cells[key];
    unique(ids);unique(refs);
    const chosen=ids.map(get),facts=refs.map(get);
    assert.equal(chosen.reduce((n,e)=>n+count(e.explanation),0),tokens);
    assert.ok(tokens<=v.limit);
    if(key!=='general')assert.ok(chosen.every(e=>subjects.includes(e.cause)));
    assert.ok(facts.every(e=>subjects.includes(e.cause)&&ids.includes(e.evidenceId)));
    assert.equal(new Set(facts.map(x=>x.cause+'-'+x.polarity)).size,refs.length);
    if(!screened){
      // Only the selected IDs are permitted, no truncation of an actual answer's references.
      const context={...r.context,items:r.context.items.filter(e=>ids.includes(e.id))};
      const expected=answerFromReport({...r,context},questions[v.index]!.text);
      assert.deepEqual(expected.referenceIds,refs);
      assert.equal(expected.answer,answer);
    }else assert.equal(refs.length+ids.length,0);
    const against=(c:Cause)=>facts.some(e=>e.cause===c&&e.polarity==='contradicts');
    const warnings=subjects.filter(c=>!against(c)&&relevance.some(e=>e.cause===c&&e.polarity==='contradicts'));
    assert.deepEqual(warnings,missingOpposition);
    const directions=new Set(facts.map(e=>e.cause)).size;
    const balanced=subjects.filter(c=>against(c)&&facts.some(e=>e.cause===c&&e.polarity==='supports')).length;
    const both=Number(directions===2);
    if(min!==0)assert.equal(both,0);
    if(key==='free')assert.equal(both,Number(min===0));
    const dropped=base.filter(id=>!refs.includes(id)).map(get);
    if(key==='kept'){
      assert.equal(dropped.length,0);
      assert.equal(both,Number(extra===0));
    }
    return {both,balanced,directions,counter:subjects.filter(against).length,
      lost:dropped.length,counterLost:dropped.filter(e=>e.polarity==='contradicts').length,
      missed:Number(min===0&&!both),warnings:warnings.length,refs:refs.length,tokens};
  });
  return {screened:Number(screened),visible:Number(min!==null),feasible:Number(min===0),
    withLocks:Number(extra===0),cells};
}

export type Score=ReturnType<typeof reviewScore>;
export function pool(rows:Score[]){
  assert.ok(rows.length);
  const tally=(f:(x:Score)=>number)=>rows.reduce((a,b)=>a+f(b),0);
  const cells=keyed(key=>{
    const total={...rows[0]!.cells[key]};
    for(const name of Object.keys(total) as (keyof typeof total)[])total[name]=tally(x=>x.cells[key][name]);
    return total;
  });
  const pairs=keyed(key=>{
    const delta=rows.map(r=>r.cells.kept.both-r.cells[key].both);
    return {wins:delta.filter(x=>x>0).length,losses:delta.filter(x=>x<0).length,ties:delta.filter(x=>!x).length};
  });
  return {n:rows.length,screened:tally(x=>x.screened),visible:tally(x=>x.visible),
    feasible:tally(x=>x.feasible),withLocks:tally(x=>x.withLocks),cells,pairs};
}
type Total=ReturnType<typeof pool>;
export function conclusion(primary:Total,all:Total){
  assert.equal(all.cells.kept.lost+primary.cells.kept.lost,0);
  return (['filtered','cheap'] as const).every(key=>primary.cells.kept.both>primary.cells[key].both&&
    all.cells.kept.balanced>=all.cells[key].balanced)?'consider':'optional';
}

// Paired delta per product. A resampled product contributes all 13 cases and the same set of questions.
export function interval(changes:number[],exposure:number){
  assert.ok(Number.isSafeInteger(exposure)&&exposure>0&&changes.length&&
    changes.every(x=>Number.isSafeInteger(x)&&Math.abs(x)<=exposure));
  let seed=2812405;
  function sample(){
    seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;
    return Math.floor((seed>>>0)/4294967296*changes.length);
  }
  const pp=(x:number)=>Number((100*x/(exposure*changes.length)).toFixed(4));
  const draws=Array.from({length:4096},()=>{
    let total=0;
    for(let i=0;i<changes.length;i++)total+=changes[sample()]!;
    return total;
  }).sort((a,b)=>a-b);
  return {pp:pp(changes.reduce(sum,0)),lower:pp(draws[Math.ceil(.025*4096)-1]!),
    upper:pp(draws[Math.ceil(.975*4096)-1]!)};
}
