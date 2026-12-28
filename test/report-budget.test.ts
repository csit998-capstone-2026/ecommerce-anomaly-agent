import assert from 'node:assert/strict';
import test from 'node:test';
import type { Evidence } from '../src/domain/contracts.ts';
import {selectReportContext} from '../src/algorithms/report-budget.ts';
import {diagnoseFixture} from '../src/agent/diagnose.ts';
import {makeFixture} from '../src/data/fixtures.ts';
import {answerFromReport} from '../src/assistant/local-report.ts';

const size=(s:string)=>s.length;
const lead='price_or_promotion_change',later='stockout';
function ev(id:string,cause:Evidence['cause'],n:number,strength=1,negative=false):Evidence{
  return {caseId:'case',evidenceId:id,cause,explanation:id.padEnd(n,'_'),
    observationIds:['input-'+id],polarity:negative?'contradicts':'supports',strength,quality:1,temporalMatch:1};
}
test('M2: anchors to the lead, a reported objection and a verified later cause, not the largest row',()=>{
  const rows=[ev('b',lead,7),ev('a',lead,3,.6),ev('c',lead,3,.4,true),ev('d',later,3,.5)];
  const result=selectReportContext(rows,{lead,later},9,size);
  assert.deepEqual(result.items.map(x=>x.id).sort(),['a','c','d']);
  assert.equal(result.estimatedTokens,9);
  assert.deepEqual(result.omittedIds,['b']);
  assert.deepEqual(selectReportContext([...rows].reverse(),{lead,later},9,size),result);
  assert.equal(selectReportContext(rows,{lead,later},0,size).items.length,0);
  assert.ok(selectReportContext(rows,{lead,later},1000,size).items.every(i=>i.mode==='full'));
});
test('M2: eliminate only exact repeats and validate the token counter and IDs',()=>{
  const a=ev('a',lead,4), b={...a,evidenceId:'b'}, c={...a,evidenceId:'c',observationIds:['another']};
  assert.equal(selectReportContext([a,b,c],{lead},900,size).items.length,2);
  assert.throws(()=>selectReportContext([a,a],{lead},900,size));
  assert.throws(()=>selectReportContext([a],{lead},900,()=>NaN));
  assert.throws(()=>selectReportContext([a],{lead},-1,size));
});
test('M2: exhaustive coverage oracle agrees across small budgets including tiny snippets and ties',()=>{
  const rows=[ev('a',lead,2),ev('b',later,4),ev('c',lead,5,.2,true),ev('d',later,2,.5,true),
    ev('e',lead,6,.6),ev('f','traffic_decline',7,.8)];
  const key=(ids:string[])=>Number(ids.includes('a')||ids.includes('e'))*8+
    Number(ids.includes('c')||ids.includes('d'))*4+Number(ids.includes('c'))*2+Number(ids.includes('b'));
  for(let budget=0;budget<=28;budget++){
    const selected=selectReportContext(rows,{lead,later},budget,size);
    let best=0;
    for(let mask=0;mask<64;mask++){
      const sub=rows.filter((_,i)=>mask&(1<<i));
      if(sub.reduce((s,r)=>s+r.explanation.length,0)<=budget)best=Math.max(best,key(sub.map(x=>x.evidenceId)));
    }
    assert.equal(key(selected.items.map(x=>x.id)),best);
    assert.equal(selected.estimatedTokens,selected.items.reduce((sum,i)=>sum+size(i.text),0));
    assert.ok(selected.estimatedTokens<=budget);
  }
});
test('M2: under 20 estimated tokens the pricing question can cite actual leading evidence',async()=>{
  const fixture=makeFixture('price_or_promotion_change',0);
  const r=await diagnoseFixture(fixture,{contextWindowTokens:900,reservedContextTokens:880,contextStrategy:'report'});
  const reply=answerFromReport(r,'原因是什么？');
  assert.ok(reply.referenceIds.some(id=>r.ranking[0]!.supportEvidenceIds.includes(id)));
  assert.ok(reply.referenceIds.every(id=>r.context.items.some(x=>x.id===id)));
});
