import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runWaves,verifyWaves} from '../scripts/concurrency-study.ts';

test('R106–108: two active slots, simultaneous keys and independent replays, drain before slot handoff',async()=>{
  const rows=await runWaves(4,false);
  const x=verifyWaves(rows);
  assert.equal(x.rounds,4);
  assert.equal(x.frontRequests,40);
  assert.equal(x.frontAccepted,8);
  assert.equal(x.activeJoins,20);
  assert.equal(x.reportJoins,4);
  assert.equal(x.replayed,24);
  assert.equal(x.admitted,20);
  assert.equal(x.completed,12);
  assert.equal(x.cancelled,8);
  assert.equal(x.peak,2);
  assert.equal(x.directSuccess,8);
  assert.equal(x.directRejected,8);
  assert.equal(x.drainChecks,4);
  assert.equal(x.guardedCancels,4);
  assert.equal(x.lateResultsHeld,4);
  assert.equal(x.reportPairs,8);
  assert.ok(x.responses>=4*40);
  assert.doesNotMatch(JSON.stringify(rows),/run-|storeId|Idempotency-Key|skuId|caseId|observationId/);
  for(const [i,row] of rows.entries()){
    assert.equal(row.cancelAt,i%2);
    assert.deepEqual(row.states,[[2,2,2,0],[2,1,1,1],[2,2,0,0],[0,0,0,0]]);
  }
  for(const edit of [
    (r:typeof rows[number])=>r.states[1]![3]=0,
    (r:typeof rows[number])=>r.peak=3,
    (r:typeof rows[number])=>r.accepted--,
    (r:typeof rows[number])=>r.physical--,
    (r:typeof rows[number])=>r.activeJoins++,
    (r:typeof rows[number])=>r.receiptKeys++,
    (r:typeof rows[number])=>r.httpAccounted--,
    (r:typeof rows[number])=>r.signatures[0]='not-validated',
  ]){
    const changed=structuredClone(rows);
    edit(changed[2]!);
    assert.throws(()=>verifyWaves(changed));
  }
  assert.throws(()=>verifyWaves(rows.slice(1)));
  assert.throws(()=>verifyWaves([]));
});
