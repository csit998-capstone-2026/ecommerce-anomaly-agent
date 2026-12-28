import {test} from 'node:test';
import assert from 'node:assert/strict';
import {roundTrip} from '../scripts/confirmation-roundtrip.ts';
test('a visible inventory observation and a masked copy round-trip through the real file picker',async()=>{
  const results=await roundTrip({profiles:1,step:0,scenarios:['E','I']});
  assert.deepEqual(results.failures,[]);
  assert.equal(results.passed,2);
  assert.deepEqual(results.events.map(item=>item.decision),['stockout','defer']);
});
