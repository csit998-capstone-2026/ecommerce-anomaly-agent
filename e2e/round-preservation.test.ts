import test from 'node:test';
import assert from 'node:assert/strict';
import {preserve,reviewPreservation} from '../scripts/round-preservation.ts';

test('S57–58 S65–67: retain original downloads across shutdown, find changed data and reject altered files',async()=>{
  const a=await preserve(2);
  assert.equal(a.files,4);assert.equal(a.reports,12);assert.equal(a.confirmations,2);
  assert.equal(a.singleDownloads,a.reports);assert.equal(a.offlineReports,a.reports);
  assert.equal(a.rejected,12);assert.equal(a.changed,4);
  assert.equal(a.changedUnqueried+a.changedRead,4);
  assert.equal(a.originalMatched,12);assert.equal(a.unchanged,8);
  assert.equal(a.receipts,2);assert.equal(a.ledger,0);
  assert.ok(a.minSize>5000&&a.maxSize<3145728);assert.ok(a.drained);
  assert.equal(a.records.length,a.files);
  assert.doesNotMatch(JSON.stringify(a),/run-[a-f0-9]|Idempotency-Key|observations|requestId|sourceUpdatedAt/);
  reviewPreservation(a);
  for(const f of [
    (x:any)=>x.changed--,(x:any)=>x.confirmations--,(x:any)=>x.reports++,(x:any)=>x.files--,
    (x:any)=>x.minSize++,(x:any)=>x.drained=false,(x:any)=>x.singleDownloads--,(x:any)=>x.ledger++,
    (x:any)=>x.records.pop(),(x:any)=>x.records.reverse(),(x:any)=>x.records[0].versions[1]=x.records[0].versions[0],
    (x:any)=>x.records[0].digest='bad',(x:any)=>x.records[0].readPrice='false'
  ]){
    const copy=structuredClone(a);f(copy);assert.throws(()=>reviewPreservation(copy));
  }
});
test('S65–67: repeat the first six stores beyond the original twenty retained tasks, normalize only ephemeral run UUIDs',async()=>{
  const a=await preserve(6),b=await preserve(6);
  assert.deepEqual(a,b);
  assert.equal(a.confirmations,6);assert.equal(a.reports,36);assert.equal(a.files,12);
  assert.ok(a.evicted>0);assert.equal(a.unique-a.evicted,20);assert.equal(a.rejected,36);
  assert.equal(a.submissions,42);assert.equal(a.unique+a.shared,42);
});
