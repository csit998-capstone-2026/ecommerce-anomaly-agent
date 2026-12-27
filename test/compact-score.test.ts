import assert from 'node:assert/strict';
import test from 'node:test';
import {localTokenizer} from '../src/experiments/replay.ts';
import {inspectInput,runDiagnosis} from '../scripts/standalone/engine.js';
import {readFile} from 'node:fs/promises';
import {reportChunks,selectReportContext} from '../src/algorithms/report-budget.ts';
import {estimateTokensHeuristic} from '../src/algorithms/context-budget.ts';
import {compileTable} from '../scripts/compact-count/table.ts';
import {measure,optionsFor,costs,choice,calibrate,chargeFor,eligible,scopeFor} from '../scripts/compact-count/score.ts';

const exact=await localTokenizer(),table=await compileTable();
const sample=async(n:string)=>{
  const z=await inspectInput(await readFile('data/mock-v1/files/examples/sample-'+n+'.json','utf8'));
  return runDiagnosis(z,z.inputVersion);
};
const r=await sample('02');
const original=JSON.stringify(r);
const focus={lead:r.ranking[0].cause,later:r.verification.laterCause};
const rows=reportChunks(r.evidence);
test('L39: train a conservative per-bin margin from development only, cap at bytes, empty bin and short-value fallback',()=>{
  const model=calibrate(['abc','uvwxyz','三','库存'],(s:string)=>s==='三'?2:1);
  const count=chargeFor(model);
  assert.equal(count('abc'),2);
  assert.equal(count('abcd'.repeat(8)),16);
  assert.equal(count('x'),1);assert.equal(count('abcde'.repeat(25)),125);
  assert.equal(count('x'.repeat(80)),80);
  assert.equal(count('x'.repeat(65)),65);
  assert.equal(model[0]!.seen,4);assert.equal(model[2]!.seen,0);
  assert.throws(()=>chargeFor([]));
  assert.throws(()=>calibrate(['abc'],()=>0));
  assert.throws(()=>calibrate(['abc'],()=>4));
  assert.throws(()=>calibrate(['abc'],()=>1.5));
});
test('L41/L44: visible evidence only, unqueried and withheld material does not leak across modes, identifier mapping is one to one',()=>{
  const one=scopeFor(r,'original');
  assert.deepEqual(one.facts,r.evidence);
  assert.deepEqual(one.focus,focus);
  assert.deepEqual(scopeFor({...r,verification:{screening:{}}},'original').facts,[]);
  assert.deepEqual(scopeFor({...r,context:{items:[]}},'original').facts,[]);
  const kept=scopeFor({...r,context:{items:[r.context.items[0]]}},'original');
  assert.equal(kept.facts.length,1);assert.equal(kept.facts[0].evidenceId,r.context.items[0].id);
  assert.throws(()=>scopeFor({...r,observations:r.observations.slice(0,1)},'short'));
  assert.throws(()=>scopeFor({...r,context:{items:[{id:'other'}]}},'original'));
  for(const mode of ['short','long','mixed'] as const){
    const m=scopeFor(r,mode);
    assert.notDeepEqual(m.facts,one.facts);assert.deepEqual(m.focus,one.focus);
    const ids=new Map();
    for(const [i,x] of m.facts.entries()){
      const {observationIds:old,...a}=r.evidence[i],{observationIds:next,...b}=x;
      assert.deepEqual(a,b);assert.equal(old.length,next.length);
      for(const [j,k] of old.entries()){
        if(ids.has(k))assert.equal(ids.get(k),next[j]);
        ids.set(k,next[j]);assert.ok(next[j].includes(mode==='short'?'row-':mode==='long'?'commerce-':'日报'));
      }
    }
    assert.ok(ids.size>1);assert.equal(new Set(ids.values()).size,ids.size);
  }
  assert.equal(JSON.stringify(r),original);
});
test('L42: reprice the actual identical wire texts independently and flag a whole overflowing packet as undeliverable',()=>{
  const scope=scopeFor(r,'original'),batch=costs(scope,optionsFor(table,calibrate([],exact),exact));
  const max=rows.reduce((s,x)=>s+exact(x.fullText),0);
  const picked=selectReportContext(r.evidence,focus,max,exact);
  const a=measure(scope,picked,max,batch.counted,batch.counted);
  assert.equal(a.actual,max);assert.equal(a.validFull,rows.length);assert.equal(a.validItems,rows.length);
  assert.ok(a.both&&a.lead&&a.counter);assert.equal(a.overflow,0);
  const low=selectReportContext(r.evidence,focus,rows.length,()=>1);
  const b=measure(scope,low,rows.length,()=>1,exact);
  assert.equal(b.overflow,1);assert.equal(b.overBy,max-rows.length);
  assert.deepEqual([b.validItems,b.validFull,b.both,b.lead,b.counter,b.empty],[0,0,0,0,0,0]);
  const safe=choice(scope,32,batch.compact);
  const ref=choice(scope,32,batch.counted);
  assert.equal(measure(scope,safe,32,batch.compact,exact).overflow,0);
  assert.deepEqual(safe.items.map(x=>x.id),ref.items.map(x=>x.id));
  const feas=eligible(scope,exact);
  assert.equal(feas.dual,1);
  const split=scope.facts.filter(e=>e.polarity==='supports'&&e.cause===focus.lead);
  const against=scope.facts.filter(e=>e.polarity==='contradicts');
  const needed=Math.min(...split.map(e=>exact(e.explanation)))+Math.min(...against.map(e=>exact(e.explanation)));
  assert.equal(feas.minimum,needed);
  for(const change of [
    x=>x.items[0].text+='changed',x=>x.estimatedTokens++,x=>x.items.push(x.items[0]),
    x=>x.items[0].id='other',x=>x.items[0].mode='unknown',x=>x.items[0].category='bad',
    x=>x.items[0].estimatedTokens--,x=>x.omittedIds.push('ghost'),x=>x.items.pop()
  ] as ((x:any)=>void)[]){
    const altered=structuredClone(picked);change(altered);
    assert.throws(()=>measure(scope,altered,max,exact,exact),String(change));
  }
  assert.throws(()=>measure(scope,picked,max-1,exact,exact));
  assert.throws(()=>batch.compact('x'));assert.equal(batch.density(rows[0]!.fullText),estimateTokensHeuristic(rows[0]!.fullText));
  assert.equal(JSON.stringify(r),original);
});
