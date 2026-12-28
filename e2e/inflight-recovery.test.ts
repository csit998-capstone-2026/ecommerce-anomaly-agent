import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser} from 'playwright-core';
import {exercise,scenarios} from '../scripts/inflight-recovery.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser?.close()});

for(const scenario of scenarios)test('R585–591: two unacknowledged joiners and a third operator / '+scenario,async()=>{
  const result=await exercise(browser,'02',scenario);
  const {counts,reads,capacity,sharing,receiptStates}=result;
  assert.deepEqual(receiptStates,Array(2).fill(scenario==='queued'?'queued':'running'));
  assert.deepEqual(counts,{accepted:2,completed:scenario==='cancel'?1:2,cancelled:scenario==='cancel'?1:0,replayed:0});
  assert.deepEqual(sharing,{activeJoins:1,reportJoins:0,guardedCancels:scenario==='queued'?0:1});
  assert.deepEqual(capacity,{peak:1,occupied:0,queued:0});
  assert.equal(reads.length,2);
  assert.equal(reads[scenario==='keep'?0:1]!.length,3);
  if(scenario==='cancel')assert.deepEqual(reads[0],['units_sold','visitors']);
  if(scenario==='keep')assert.deepEqual(reads[0],reads[1]);
});
