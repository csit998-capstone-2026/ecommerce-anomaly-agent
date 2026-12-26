import {test} from 'node:test';
import assert from 'node:assert/strict';
import {repairReview} from '../src/experiments/repair-review.ts';
import {readRepairInput,resultPath} from '../eval/repair-sources.ts';

test('R63-R66: preserve the paired denominators, conservative outcomes and the real recovery traces',async()=>{
  const proof=await repairReview();
  assert.equal(proof.schema,'snapshot-repair-1');
  assert.match(proof.digest,/^[0-9a-f]{64}$/);
  const {all,recoverable:r,controls,denied}=proof.summary;
  assert.equal(all.inputs,12);
  assert.equal(controls.n,24);
  assert.equal(r.n,denied.n*2);
  assert.equal(all.n,controls.n+r.n+denied.n);
  assert.equal(r.local.matched,r.n);
  assert.equal(r.restart.matched,r.n);
  assert.equal(r.savedCalls,r.restart.calls-r.local.calls);
  assert.ok(r.savedCalls>0);
  assert.ok(r.local.matched>r.late.matched);
  assert.ok(r.local.matched>r.single.matched);
  assert.equal(r.more,0);
  assert.equal(denied.local.isolated,denied.n);
  assert.equal(denied.matchedPairs,0);
  assert.equal(all.local.forbidden+all.local.wrong+all.local.costViolations,0);
  const first=proof.traces.omit;
  assert.equal(first.metric,'units_sold');
  assert.equal(first.local.ledger.at(0)?.faulted,true);
  assert.equal(first.local.ledger.filter(r=>r.metric==='visitors').length,1);
  assert.equal(first.restart.ledger.filter(r=>r.metric==='visitors').length,2);
  assert.equal(proof.traces.approval.local.scans,0);
  assert.ok(Buffer.byteLength(JSON.stringify(proof))<100000);
  assert.doesNotMatch(JSON.stringify(proof),/sourceUpdatedAt|observationId|skuId|caseId|storeId|runId|\.ts"|fetchedAt/);
});

test('R66: a change in the reported totals, a caller or any fixture invalidates the comparison',async()=>{
  for(const name of [resultPath,'src/agent/diagnose.ts','src/runtime/publication.ts',
    'src/runtime/read-integrity.ts','scripts/repair-study.ts','eval/repair-study.ts',
    'data/rehearsal/gap.json','data/uci-replay/example.json']){
    await assert.rejects(repairReview(async path=>{
      const bytes=await readRepairInput(path);
      return path===name?Buffer.concat([bytes,Buffer.from('\n')]):bytes;
    }),name);
  }
});
