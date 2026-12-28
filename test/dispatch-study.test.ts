import test from 'node:test';
import assert from 'node:assert/strict';
import { studyPlan, studyMethods, runStudyCell, checkStudy } from '../scripts/dispatch-study.ts';

test('each of 768 paired schedule cells rotates all orders and has controls',()=>{
  const plan=studyPlan();
  assert.equal(plan.length,768);assert.equal(new Set(plan.map(x=>x.id)).size,768);
  for(const mode of studyMethods){
    assert.equal(plan.filter(x=>x.order[0]===mode).length,192);
    for(const row of plan)assert.equal(row.order.filter(x=>x===mode).length,1);
  }
  assert.throws(()=>checkStudy([]));
});
test('all schedulers compute the same outputs under failures and never exceed the concurrency bound',async()=>{
  for(const scenario of new Set(studyPlan().map(x=>x.scenario))){
    const spec=studyPlan().find(x=>x.scenario===scenario&&x.cap===2)!;
    const cells=[];
    for(const method of spec.order)cells.push(await runStudyCell(spec,method,0));
    assert.equal(new Set(cells.map(x=>x.value)).size,1);
    assert.equal(new Set(cells.map(x=>x.calls)).size,1);
    assert.ok(cells.every(x=>x.peak<=2));
  }
});
