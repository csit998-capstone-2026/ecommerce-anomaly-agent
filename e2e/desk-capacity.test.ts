import {test} from 'node:test';
import assert from 'node:assert/strict';
import {measure} from '../scripts/desk-study/live.ts';
import {readLog} from '../scripts/desk-study/review.ts';

test('F26–F36: two real HTTP processes, simultaneous writers, service rotation, restart and read-back',async()=>{
  let bytes='';
  const stamp='c'.repeat(64);
  await measure('trial',stamp,async row=>{bytes+=row});
  const out=readLog(bytes,stamp,'trial');
  assert.equal(out.status,'complete');
  assert.equal(out.totals?.events,19);assert.equal(out.totals?.closed,3);
  assert.equal(out.totals?.historyChecks,16);assert.equal(out.totals?.reopens,4);
  assert.equal(out.totals?.recoveries,16);
  assert.doesNotMatch(bytes,/run-|SKU-|\/tmp|localhost|127\.0\.0\.1|价格|followup.sqlite|[0-9a-f]{8}-[0-9a-f]{4}-/);
});
