import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {applicationFiles} from '../scripts/browser-rehearsal.ts';
import {loadReference,validateReference,predictionDigest} from '../scripts/operator-roundtrip-reference.ts';
import {checkRoundTrip} from '../scripts/check-rehearsal.ts';

test('R19-R20: the old file still has its original errors but the new receipt has its own exact version',async()=>{
  const first=JSON.parse(await readFile('eval/results/confirmation-first.json','utf8'));
  const current=await loadReference();
  assert.equal(first.rows.length,288);
  assert.equal(current.rows.length,288);
  assert.equal(current.rows.filter((r,i)=>first.rows[i].default.decision!==r.default.decision).length,48);
  assert.equal(current.rows.filter(r=>r.default.decision===r.label.primary).length,288);
  assert.equal(first.rows.filter((r:any)=>r.default.decision===r.label.primary).length,240);
  const masked=current.rows.findIndex(r=>r.label.scenario==='I');
  const row=current.rows[masked];
  assert.equal(row.default.decision,'defer');
  assert.notEqual(row.default.reason,first.rows[masked].default.reason);
  assert.match(row.digest,/^[0-9a-f]{64}$/);
  const raw=JSON.parse(await readFile('eval/results/operator-reference.json','utf8'));
  for(const field of ['reason','reads','status','initial','later']){
    const changed=structuredClone(raw);
    changed.predictions[0][field]=field==='reads'?['visitors','units_sold']:'unknown';
    assert.throws(()=>validateReference(changed,current.regression));
  }
  assert.throws(()=>validateReference({...raw,rows:raw.rows.slice(1)},current.regression));
});

test('R21: a changed reason or read order with the same decision and read count fails audit',async()=>{
  const {rows}=await loadReference();
  const row=rows[0]!;
  const event={id:row.label.caseId,decision:row.default.decision,matchedReference:true,reads:row.default.reads.length,
    at:'2026-11-01T00:01:00Z',ms:28,predictionDigest:row.digest};
  const data={startHash:'v',finishHash:'v',planned:1,step:0,passed:1,matchedReference:1,failures:[],events:[event]};
  assert.equal(checkRoundTrip(data,[row],'v').correct,1);
  for(const predictionDigestValue of [undefined,predictionDigest({...row.default,reason:'x'}),
      predictionDigest({...row.default,reads:row.default.reads.toReversed()})]){
    const events=[{...event,predictionDigest:predictionDigestValue}];
    assert.throws(()=>checkRoundTrip({...data,events},[row],'v'));
  }
});

test('R22: fingerprint covers the operational UI, revisions, study panel and protocol',async()=>{
  const files=await applicationFiles();
  assert.deepEqual(files,Array.from(new Set(files)).sort());
  for(const name of ['web/index.html','web/supplements.js','web/business-view.js','web/operator-review.css',
    'web/operator-review.js','web/runtime-ui.js','scripts/confirmation-roundtrip.ts',
    'eval/results/operator-reference.json','data/rehearsal/gap.json','data/uci-replay/example.json']){
    assert.ok(files.includes(name),name);
  }
});
