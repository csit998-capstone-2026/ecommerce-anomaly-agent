import {test} from 'node:test';
import assert from 'node:assert/strict';
import {countBoundaries,rateBoundaries} from '../scripts/count-study.ts';
test('R269: equalities have separate strict and inclusive reference answers',()=>{
  const {daily,large}=countBoundaries();
  assert.equal(daily.groups,182*2*64);
  assert.equal(large.groups,182*2);
  for(const row of [daily,large]){
    assert.equal(row.queries,row.groups*6);
    assert.deepEqual(row.cross,{misses:0,extra:0});
    assert.ok(row.float.misses+row.float.extra>0);
    assert.ok(row.firstDifference);
    assert.equal(row.firstDifference!.actual===row.firstDifference!.expected,false);
  }
});
test('R270: keep visitor groups and order offsets separate, include both formula orders',()=>{
  const run=rateBoundaries();
  assert.equal(run.combinations,run.conversion.groups);
  assert.equal(run.perVisitor.groups,run.combinations);
  assert.ok(run.combinations>2000);
  for(const row of [run.conversion,run.perVisitor]){
    assert.equal(row.queries,row.groups*3);
    assert.deepEqual(row.cross,{misses:0,extra:0});
    assert.ok(row.float.misses>0);
    assert.equal(row.float.extra,0);
  }
});
