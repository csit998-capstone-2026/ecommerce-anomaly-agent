import {test} from 'node:test';
import assert from 'node:assert/strict';
import {casesFor} from '../scripts/market/generate.ts';
import {maskedCase,twin,checkMissing,makeChange,restored,checkScope,compareReads} from '../scripts/revision-pairs/cases.ts';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {buildSupplementPlan,applySupplement} from '../src/runtime/supplements.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {runDiagnosis} from '../scripts/standalone/engine.js';

async function task(input:any){
  const inputVersion=versionOf(input);
  return runDiagnosis({input,inputVersion},inputVersion);
}
test('L54: hidden measurements can only come from an otherwise equal product twin',async()=>{
  const sample=casesFor('development',8);
  for(const {truth,input} of sample){
    const p=twin(sample,input);
    if(truth.scenario!=='supplyHidden'&&truth.scenario!=='visitsHidden'){
      assert.equal(p,undefined);continue;
    }
    assert.ok(p);assert.ok(p.rows.length>=6);assert.equal(p.source,'核实日报');
    assert.equal(p.rows[0].metric,truth.scenario==='supplyHidden'?'stock_on_hand':'visitors');
    if(truth.scenario==='supplyHidden')assert.ok(p.rows.every(x=>x.value===0));
    assert.equal(restored(input,p),false);assert.equal(restored(p.original,p),true);
    const observed=structuredClone(p.original);
    observed.observations[0].value!++;
    assert.throws(()=>checkMissing(input,observed));
    assert.throws(()=>checkMissing(p.original,p.original));
    assert.throws(()=>checkMissing(input,structuredClone(casesFor('development',7)[1].input)));
    const altered=structuredClone(input);altered.observations.pop();
    assert.throws(()=>twin(sample,altered));
  }
});
test('L55: four faults, two sources and both windows fully cross the six measurements',()=>{
  const cells=new Set<string>(),sample=casesFor('development',8);
  for(let n=0;n<96;n++){
    const {input,mask}=maskedCase(sample,n);
    acceptBusinessInput(input);assert.equal(mask.rows.length,1);
    const {metric,observedDate}=mask.rows[0];
    const mode=mask.source==='核实日报'?'other':'original';
    const w=observedDate===input.diagnosisCase.anomalyWindow.start?'after':'before';
    cells.add([metric,mask.reason,w,mode].join(' '));
    assert.ok(!restored(input,mask));assert.ok(restored(mask.original,mask));
    const plan=buildSupplementPlan({...input,queriedMetrics:[metric],verification:{}} as any,versionOf(input));
    assert.equal(plan.total,1);assert.equal(plan.slots[0].reason,mask.reason);
    const change=makeChange(input,mask,plan,1);
    const revised=applySupplement(input,plan,change);
    assert.ok(restored(revised,mask));
    assert.ok(checkScope(input,revised,plan,change));
    const edited=structuredClone(revised);edited.observations.at(-1).value=9999;
    assert.throws(()=>checkScope(input,edited,plan,change));
  }
  assert.equal(cells.size,96);
  for(const id of [-1,96,2.1])assert.throws(()=>maskedCase(sample,id));
});
test('L53–56: independent list includes only read gaps, then first and remaining, with no disclosed filled days',async()=>{
  const s=casesFor('development',8),input=s.find(x=>x.truth.scenario==='visitsHidden')!.input;
  const m=twin(s,input)!,r=await task(input),plan=buildSupplementPlan(r,r.inputVersion);
  assert.ok(plan.total>1);
  assert.equal(compareReads(input,r,plan),true);
  for(const edit of [{slots:plan.slots.slice(1)},{total:0},{slots:plan.slots.toReversed()},{conflictCount:1},
    {slots:[{...plan.slots[0],reason:'stale'},...plan.slots.slice(1)]}])
    assert.throws(()=>compareReads(input,r,{...plan,...edit}));
  assert.throws(()=>compareReads(input,{...r,observations:r.observations.slice(1)},plan));
  const patch=makeChange(input,m,plan,1);
  assert.equal(patch.entries.length,1);
  const next=applySupplement(input,plan,patch),r2=await task(next);
  const rest=buildSupplementPlan(r2,r2.inputVersion);
  assert.equal(compareReads(next,r2,rest),true);
  assert.equal(rest.total,plan.total-1);
  assert.ok(restored(applySupplement(next,rest,makeChange(next,m,rest,2)),m));
  assert.throws(()=>makeChange(next,m,plan,2));
});
