import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rehearsalPlan} from '../scripts/browser-rehearsal.ts';

test('a rehearsal sequence covers the complete condition matrix and cycles records across modules',()=>{
  const plan = rehearsalPlan();
  assert.equal(plan.length,8*5*4);
  assert.equal(new Set(plan.map(x=>[x.sample,x.module,x.width].join(':'))).size,160);
  assert.equal(new Set(plan.slice(0,8).map(x=>x.sample)).size,8);
  assert.deepEqual(plan,rehearsalPlan());
  for (const [i,r] of plan.entries()) {
    if(i>0) assert.notEqual(r.sample,plan[i-1].sample);
    assert.ok([1,2,3,4,5].includes(r.module));
    assert.ok(r.height>=720);
  }
});
