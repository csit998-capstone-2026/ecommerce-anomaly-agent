import test from 'node:test';
import assert from 'node:assert/strict';
import {replayRound,sampleReplay,normalizeLedger,confirmLedger} from '../scripts/round-http.ts';
test('S23/S33: two real batches from the built-in practice file, same store version and real receipt recovery',async()=>{
  const result=await sampleReplay();
  assert.equal(result.submitted,7);assert.equal(result.accepted,4);
  assert.equal(result.receipts,1);assert.equal(result.shared,3);
  assert.equal(result.reads,result.toolCalls);assert.ok(result.reads>=8);
  assert.equal(result.ledger,0);assert.ok(result.drained);
  assert.equal(result.rows.length,1);
  for(const mutate of [
    (v:any)=>v.ledger++,(v:any)=>v.submitted++,(v:any)=>v.reads++,(v:any)=>v.toolCalls++,
    (v:any)=>v.accepted++,(v:any)=>v.receipts++,(v:any)=>v.shared++,
    (v:any)=>v.rows[0].orders[0].reverse(),(v:any)=>v.rows[0].reads++,
    (v:any)=>v.rows[0].versions[0]='abc',(v:any)=>v.drained=false
  ]){
    const fake=structuredClone(result);mutate(fake);assert.throws(()=>confirmLedger(fake,'sample'),String(mutate));
  }
});
test('S35–38: alternate the order, evict old tasks, recompute same outcomes from the first six stores',async()=>{
  const a=await replayRound(6),b=await replayRound(6);
  assert.equal(a.rows.length,6);assert.equal(a.submitted,42);assert.equal(a.receipts,6);
  assert.equal(a.accepted+a.shared,42);assert.equal(a.ledger,0);assert.ok(a.drained);
  assert.equal(a.accepted-a.evicted,a.retained);assert.equal(a.retained,20);
  assert.deepEqual(normalizeLedger(a),normalizeLedger(b));
  assert.ok(a.rows[0]!.volumeFirst);assert.equal(a.rows[1]!.volumeFirst,false);
  assert.doesNotMatch(normalizeLedger(a),/run-[a-f0-9]|Idempotency-Key|observations|requestId/);
});
