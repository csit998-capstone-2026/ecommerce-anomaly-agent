import assert from 'node:assert/strict';
import {test} from 'node:test';
import {casesFor} from '../scripts/market/generate.ts';
import {challenge} from '../scripts/operator-corpus.ts';
import {compare,assess,groupResults,outcome,actualTrial} from '../scripts/immutable/measure.ts';
import {loadBusinessDataset} from '../src/data/json-tools.ts';
import {modes} from '../scripts/immutable/controller.ts';

const source=()=>casesFor('confirmation',4)[10]!.input;
test('R477–479: every arm reads a real adapter. A missing future observation is caught even when both decline to decide',async()=>{
  const d=source();
  const main=await compare(d,4);
  assert.equal(main.existing.sequence,'uvsovo');
  assert.equal(main.project.sequence,'uvso');
  assert.equal(main.project.saved,2);
  assert.equal(main.project.view,main.existing.view);
  assert.equal(main.last.sequence,'uvsov');
  const broad=await compare(d,5);
  assert.equal(broad.project.sequence,'uvsovom');
  assert.equal(broad.project.view,broad.existing.view);
  assert.equal(broad.first.decision,broad.existing.decision);
  const scored=assess(broad.existing,broad.first);
  assert.equal(scored.lostMetric,true);assert.equal(scored.different,true);
  assert.equal(scored.changed,false);
  const no=await compare(d,2);
  for(const k of modes)assert.deepEqual(no[k],no.existing);
});
test('R479: reread counts and reason for a conservative stop may differ. Changes in evidence or recommendation may not',async()=>{
  const input=source();
  const {report:r}=await actualTrial(input,'existing',4);
  const view=outcome(r);
  const other=structuredClone(r);
  other.verification.reason='alternate stop explanation';
  other.observations.reverse();
  assert.deepEqual(outcome(other),view);
  for(const change of [
    (x:any)=>x.ranking[0].score+=.01,(x:any)=>x.evidence[0].polarity='none',
    (x:any)=>x.recommendation='altered',(x:any)=>x.verification.salesGap='conflict',
    (x:any)=>x.context.estimatedTokens++,(x:any)=>x.context.items=[],
    (x:any)=>x.observations[0].source='foreign',(x:any)=>x.salesSummary.changeRatio=2,
  ]){
    const changed=structuredClone(r);change(changed);
    assert.notEqual(outcome(changed).view,view.view);
  }
});
test('R480–481: reject fabricated reads, inconsistent totals and double-counted products',async()=>{
  const counter=[...challenge('confirmation')].find(x=>x.label.scenario==='conflict')!.input;
  const rows=[{group:'one',pair:await compare(source(),4)},{group:'one',pair:await compare(counter,4)}];
  const a=groupResults(rows,4);
  assert.deepEqual([a.inputs,a.products,a.methods.project.helped,a.methods.project.groups],[2,1,2,1]);
  assert.equal(a.methods.project.different,0);assert.equal(a.methods.project.saved,3);
  assert.equal(a.methods.project.steps,3);
  for(const change of [
    (o:any)=>o.existing.sequence='uuvvso',(o:any)=>o.project.saved++,(o:any)=>o.project.rows=-1,
    (o:any)=>o.project.halted=null,(o:any)=>o.project.sequence=o.existing.sequence+'p',
    (o:any)=>o.project.view='missing',(o:any)=>o.existing.steps=10,(o:any)=>delete o.last,
  ]){
    const altered=structuredClone(rows);change(altered[0]!.pair);
    assert.throws(()=>groupResults(altered,4));
  }
  const forged=structuredClone(rows);
  forged[0]!.pair.project.view='a'.repeat(64);
  assert.equal(groupResults(forged,4).methods.project.different,1);
  const uci=await loadBusinessDataset('data/uci-replay/example.json');
  const publicCase=await compare(uci,4);
  for(const k of modes)assert.deepEqual(publicCase[k],publicCase.existing);
});
