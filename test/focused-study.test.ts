import {test} from 'node:test';
import assert from 'node:assert/strict';
import {questionBank,scoreReferences,strengthBaseline,compareQuestions,summarizeQuestions} from '../eval/focused-study.ts';
import {loadBusinessDataset,createJsonReadOnlyTools} from '../src/data/json-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import type {Evidence,Cause} from '../src/domain/contracts.ts';

const evidence=(evidenceId:string,cause:Cause,polarity:Evidence['polarity'],strength:number)=>({
  evidenceId,cause,polarity,quality:1,temporalMatch:1,strength,
}) as Evidence;
const items=[evidence('s','stockout','supports',1),evidence('c','stockout','contradicts',.91),
  evidence('t','traffic_decline','supports',.6),evidence('x','conversion_decline','contradicts',1)];
const pair=questionBank.find(q=>q.causes.includes('stockout')&&q.causes.includes('traffic_decline'))!;
const anti=questionBank.find(q=>q.causes.includes('stockout')&&q.against)!;

test('R92: independent prompts and annotations cover all four causes and six unordered pairs',()=>{
  assert.equal(new Set(questionBank.map(q=>q.prompt)).size,14);
  assert.equal(questionBank.filter(q=>q.against).length,4);
  assert.equal(questionBank.filter(q=>q.causes.length===2&&!q.against).length,6);
  assert.equal(new Set(questionBank.map(q=>[q.against,...q.causes.toSorted()].join('/'))).size,14);
  assert.match(pair.prompt,/缺货.*流量/);
  assert.match(anti.prompt,/反证/);
});
test('R92: independent strength ordering omits the second candidate when both top facts name one cause',()=>{
  assert.deepEqual(strengthBaseline(items,pair,2),['s','c']);
  assert.deepEqual(strengthBaseline([...items].reverse(),anti,4),['c']);
  assert.deepEqual(strengthBaseline([items[0]],anti,2),[]);
  const tied=[{...items[0],evidenceId:'b'}, {...items[0],evidenceId:'a'}];
  assert.deepEqual(strengthBaseline(tied,pair,2),['a','b']);
});
test('R93: count missing visible cause separately from an absent subject and from polarity tradeoffs',()=>{
  const complete=scoreReferences(items,pair,2,['s','t']);
  assert.equal(complete.eligible,true);
  assert.equal(complete.allCovered,true);
  assert.equal(complete.pairsAvailable,true);
  assert.equal(complete.paired,false);
  assert.equal(complete.allRequestedAvailable,true);
  const same=scoreReferences(items,pair,2,['s','c']);
  assert.equal(same.allCovered,false);
  assert.equal(same.paired,true);
  const partial=scoreReferences(items.slice(0,2),pair,4,['s','c']);
  assert.equal(partial.allCovered,true);
  assert.equal(partial.allRequestedAvailable,false);
  assert.equal(partial.paired,true);
  const missing=scoreReferences([items[0]],anti,4,[]);
  assert.equal(missing.eligible,false);
  assert.equal(missing.allCovered,false);
  assert.equal(missing.noEvidenceCitation,false);
  const other=scoreReferences([items[0]],anti,4,['s']);
  assert.equal(other.unrelated,true);
  assert.equal(other.noEvidenceCitation,true);
  assert.equal(other.allCovered,false);
});
test('R93: off-subject, duplicate, invented and excessive references cannot receive full credit',()=>{
  for(const [ids,key] of [[['s','x','t'],'unrelated'],[['s','t','u'],'outsideBudget'],
    [['s','t','s'],'duplicate'],[['s','c','t'],'overCap']] as const){
    const score=scoreReferences(items,pair,key==='overCap'?2:4,ids);
    assert.equal(score[key],true);
    assert.equal(score.allCovered,false);
  }
  assert.throws(()=>scoreReferences([...items,items[0]],pair,2,[]));
});
test('R94: require each budget and question exactly once per case. Reconcile the paired outcomes',async()=>{
  const data=await loadBusinessDataset('data/mock-v1/files/examples/sample-02.json');
  const r=await diagnoseWithTools(data.diagnosisCase,createJsonReadOnlyTools(data));
  const rows=compareQuestions(r,s=>Math.ceil(s.length/4));
  assert.equal(rows.length,140);
  const summary=summarizeQuestions(rows);
  assert.equal(summary.cases,1);
  assert.equal(summary.conditions.length,10);
  assert.throws(()=>summarizeQuestions(rows.slice(1)));
  assert.throws(()=>summarizeQuestions([rows[1],...rows.slice(1)]));
  const invalid=structuredClone(rows);
  invalid[0].references.focused=['invented'];
  assert.equal(summarizeQuestions(invalid).promote,false);
  for(const c of summary.conditions){
    assert.equal(c.n,14);
    assert.equal(c.eligible+c.unanswerable,c.n);
    assert.equal(c.focused.outsideBudget+c.focused.noEvidenceCitation+c.focused.unrelated,0);
    for(const key of ['allCovered','paired'] as const){
      assert.equal(c.focused[key]-c.strength[key],c.pairedDelta[key].wins-c.pairedDelta[key].losses);
    }
  }
});
