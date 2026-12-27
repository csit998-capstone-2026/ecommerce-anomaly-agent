import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseFocus} from '../src/assistant/evidence-focus.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {casesFor} from '../scripts/market/generate.ts';
import {prepareNote,questions,methods,budgets} from '../scripts/inquiry/compare.ts';

const count=await localTokenizer();
const sample=casesFor('confirmation',1);
async function fixture(n=5,budget=1024){
  const {input}=sample[n]!;
  return diagnoseWithTools(input.diagnosisCase,createSnapshotReadTools(input,versionOf(input)),{
    synthetic:true,provenance:input.provenance,contextWindowTokens:15360+budget,contextTokenCounter:count,
  });
}

test('every fixed handoff question goes through the real two-topic answerer',()=>{
  assert.equal(questions.length,6);
  assert.equal(new Set(questions.map(q=>q.topics.toSorted().join('/'))).size,6);
  for(const q of questions){
    const focus=parseFocus(q.text)!;
    assert.deepEqual(focus.causes,q.topics);assert.equal(focus.against,false);assert.equal(focus.offer,undefined);
  }
  assert.deepEqual(questions[0]!.topics,['traffic_decline','conversion_decline']);
});

test('a 32 token note adds checkout evidence, keeps traffic counter-evidence and flags an unread objection',async()=>{
  const r=await fixture(),before=structuredClone(r);
  const query=prepareNote(r,count);
  const {cells,extra,visible}=query(0,32);
  assert.equal(visible.length,3);
  assert.deepEqual(cells.general.refs,['ev-traffic_decline-2']);
  assert.equal(cells.general.tokens,27);
  assert.deepEqual(cells.kept.refs,['ev-traffic_decline-2','ev-conversion_decline-3']);
  assert.equal(cells.kept.tokens,24);
  assert.match(cells.kept.answer,/访客.*未明显下降[\s\S]+转化.*下降/);
  assert.deepEqual(cells.kept.missingOpposition,['conversion_decline']);
  assert.equal(extra,0);
  const longer=query(0,64).cells.kept;
  assert.equal(longer.refs.length,3);
  assert.deepEqual(longer.missingOpposition,[]);
  assert.match(longer.answer,/价格或促销/);
  assert.equal(query(0,0).extra,24);
  for(const b of budgets)for(let i=0;i<questions.length;i++){
    const {cells}=query(i,b);
    for(const k of methods)assert.ok(cells[k].tokens<=b);
    for(const id of cells.general.refs)assert.ok(cells.kept.refs.includes(id));
  }
  assert.deepEqual(r,before);
  assert.throws(()=>query(-1,3));assert.throws(()=>query(0,1025));
});

test('handoff is never a way to recover a hidden item or diagnose a screened-out case',async()=>{
  const small=await fixture(5,32),review=prepareNote(small,count);
  const one=review(0,128);
  assert.equal(one.extra,null);assert.equal(one.visible.length,1);
  for(const key of methods){
    assert.deepEqual(one.cells[key].refs,['ev-traffic_decline-2']);
    assert.deepEqual(one.cells[key].missingOpposition,[]);
  }
  const normal=prepareNote(await fixture(0),count)(0,32);
  assert.equal(normal.screened,true);
  assert.equal(normal.extra,null);
  for(const method of methods)assert.deepEqual(normal.cells[method].refs,[]);
  const sealed=prepareNote(await fixture(5,0),count)(0,128);
  assert.equal(sealed.visible.length,0);
  assert.equal(sealed.extra,null);
});

test('a citation must refer to the right observation, ID, direction and actual selected text',async()=>{
  const source=await fixture();
  const damage=(edit:(r:typeof source)=>void)=>{
    const r=structuredClone(source);edit(r);assert.throws(()=>prepareNote(r,count));
  };
  damage(r=>r.evidence[0]!.caseId='wrong');
  damage(r=>r.context.items[0]!.text='foreign');
  damage(r=>r.context.items.push({...r.context.items[0]!}));
  damage(r=>r.observations[0]!.skuId='other');
  damage(r=>r.ranking.forEach(h=>h.contradictionEvidenceIds=[]));
  damage(r=>r.observations.push({...r.observations[0]!}));
  damage(r=>r.context.omittedIds.push(r.context.items[0]!.id));
});
