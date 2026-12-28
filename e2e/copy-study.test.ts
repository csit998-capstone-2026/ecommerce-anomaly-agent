import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewRows} from '../scripts/desk-copies/results.ts';
import {measure} from '../scripts/desk-copies/experiment.ts';
test('F101–113: 16 crossed schedules using real HTTP processes, a third writer during page transfer, and recovered contents', {timeout:120000},async()=>{
  const stamp='7'.repeat(64);
  const bytes=await measure(stamp,'trial');
  const r=reviewRows(bytes,stamp,'trial');
  assert.equal(r.n,16);assert.equal(r.mid,4);
  assert.equal(r.end.items,80);assert.equal(r.end.events,400);
  for(const group of [...Object.values(r.actions),...Object.values(r.orders)])assert.equal(group.n,4);
  assert.doesNotMatch(bytes,/https?:|\b[0-9a-f]{8}-[0-9a-f]{4}-|127\.0\.0\.1|\.sqlite|run-|storeId|skuId|\bkey\b/i);
  assert.throws(()=>reviewRows(bytes,stamp,'observe'));
});
