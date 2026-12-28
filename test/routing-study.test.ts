import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routingDraw, routingTrial, strategies } from '../scripts/routing-study.ts';

test('paired routing has sealed outcomes, full crossed coverage and no hidden fault labels in offers',()=>{
  const draw=routingDraw();
  assert.equal(draw.length,64*32*6);
  assert.equal(new Set(draw.map(x=>[x.profile,x.request,x.scenario].join('-'))).size,draw.length);
  assert.deepEqual(draw[0],routingDraw()[0]);
  for(const row of draw){
    for(const option of row.options)assert.deepEqual(Object.keys(option).sort(),['cost','id','p']);
    for(const policy of strategies){
      const run=routingTrial(row,policy);
      assert.ok(run.cost<=row.budget&&run.attempts.length<=2);
      assert.equal(new Set(run.attempts).size,run.attempts.length);
      assert.ok(run.attempts.every(id=>row.options.some(o=>o.id===id)));
      if(row.scenario==='once')assert.ok(run.attempts.length<=1);
    }
  }
});
test('a method cannot see replay outcomes when picking its first path',()=>{
  for(const row of routingDraw().slice(0,32)){
    for(const policy of strategies){
      const run=routingTrial(row,policy);
      const flipped=routingTrial({...row,outcomes:Object.fromEntries(Object.entries(row.outcomes).map(([k,v])=>[k,!v]))},policy);
      assert.equal(run.attempts[0],flipped.attempts[0]);
    }
  }
});
