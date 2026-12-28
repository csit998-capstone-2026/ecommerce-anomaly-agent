import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadBusinessDataset,createJsonReadOnlyTools} from '../src/data/json-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {buildSupplementPlan,applySupplement,changedSlots} from '../src/runtime/supplements.ts';
import {revisionCopy} from '../web/review-sheet.js';

async function scenario(name='weekday',source='人工复核'){
  const input=await loadBusinessDataset('data/rehearsal/'+name+'.json');
  const report=await diagnoseWithTools(input.diagnosisCase,createJsonReadOnlyTools(input),{synthetic:input.synthetic});
  const plan=buildSupplementPlan(report,versionOf(input));
  const change={source,sourceUpdatedAt:'2026-02-04T03:00:00Z',fetchedAt:'2026-02-04T04:00:00Z',
    entries:plan.slots.toReversed().map(({metric,observedDate},i)=>({metric,observedDate,value:i?0:94}))};
  const target=applySupplement(input,plan,change);
  const patch={body:JSON.stringify(change),parentVersion:versionOf(input),inputVersion:versionOf(target),
    changes:changedSlots(plan,change)};
  return {input,patch,target};
}
test('R192–194: copy is byte-equivalent after parsing, preserves zeros and non-queried fields, in server order',async()=>{
  const {input,patch,target}=await scenario();
  assert.equal(patch.changes.length,2);
  const old=structuredClone({input,patch});
  const merged=await revisionCopy(input,patch);
  assert.deepEqual(merged,target);
  assert.deepEqual({input,patch},old);
  assert.deepEqual(merged.observations.slice(-2).map(o=>o.value),[0,94]);
  assert.equal(merged.observations.length,input.observations.length+2);
  merged.observations[0].value=888;
  assert.deepEqual(input,old.input);
});
test('R194: keep other sources, replace a missing row only in the original source',async()=>{
  const added=await scenario('gap');
  const position=added.input.observations.findIndex(o=>o.metric==='price'&&o.observedDate==='2024-11-04');
  const {input,patch,target}=await scenario('gap',added.input.observations[position].source);
  for(const data of [added,{input,patch,target}]){
    assert.deepEqual(await revisionCopy(data.input,data.patch),data.target);
  }
  assert.equal(target.observations.length,input.observations.length);
  assert.equal(added.target.observations.length,added.input.observations.length+1);
  assert.equal(target.observations[position].value,94);
  assert.equal(added.target.observations[position].status,'missing');
});
test('R193/194: distrust either version, reordered changes, assignments to a valid day and altered patch values',async()=>{
  const {input,patch}=await scenario();
  const permuted=structuredClone(input);
  permuted.observations.reverse();
  await assert.rejects(revisionCopy(permuted,patch),/原版/);
  const forged=JSON.parse(patch.body);
  forged.entries[0].value=999;
  for(const edit of [{inputVersion:'0'.repeat(64)},{changes:patch.changes.toReversed()},
     {changes:patch.changes.slice(0,1)},{body:JSON.stringify(forged)}]){
    await assert.rejects(revisionCopy(input,{...patch,...edit}));
  }
  const ok=input.observations.find(o=>o.metric==='units_sold'&&o.status==='ok')!;
  forged.entries[0].observedDate=ok.observedDate;
  await assert.rejects(revisionCopy(input,{...patch,body:JSON.stringify(forged),
    changes:[patch.changes[0],{...patch.changes[1],observedDate:ok.observedDate}]}),/有效/);
});
