import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runWaves,verifyWaves,sourceStamp} from '../scripts/concurrency-study.ts';

test('R108: validate wave limits before starting a server',async()=>{
  for(const count of [0,1.2,-1,Number.NaN,121,Number.POSITIVE_INFINITY])await assert.rejects(runWaves(count,false));
  assert.throws(()=>verifyWaves([]));
});
test('R108: pin the run store, read audit, sample data and replay procedure',async()=>{
  const first=await sourceStamp();
  const second=await sourceStamp();
  assert.deepEqual(first,second);
  assert.match(first.digest,/^[0-9a-f]{64}$/);
  for(const path of ['scripts/concurrency-study.ts','src/server.ts','src/runtime/run-store.ts','src/runtime/admission.ts',
    'src/runtime/read-integrity.ts','src/runtime/replay-index.ts','src/data/json-tools.ts','src/agent/diagnose.ts',
    'data/rehearsal/gap.json','data/mock-v1/files/examples/sample-02.json','data/uci-replay/example.json',
    'specs/002-operator-reliability/same-version.md','package-lock.json'])assert.ok(first.files.includes(path),path);
});
