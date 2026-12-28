import assert from 'node:assert/strict';
import test from 'node:test';
import {signature,checkRun} from '../scripts/local-parity-study.ts';
import {questions} from '../scripts/local-parity/compare.ts';

test('L27/L28: fixed questions and fresh code identities are checked before a result is accepted',async()=>{
  const stamp=await signature();
  assert.equal(questions.length,8);
  assert.equal(stamp.questions.length,64);
  assert.match(stamp.worker,/^[a-f0-9]{64}$/);
  for(const path of ['src/algorithms/ranking.ts','src/algorithms/verification.ts','scripts/standalone/session.js',
    'scripts/standalone/worker.js','scripts/local-parity/browser.ts','scripts/local-parity/service.ts',
    'e2e/local-parity.test.ts','data/uci-replay/daily.csv','specs/008-local-agent/parity.md'])
    assert.match(stamp.files[path],/^[a-f0-9]{64}$/);
  assert.ok(!stamp.files['scripts/standalone/page.css']);
  const envelope={schema:'local-parity-v1',stamp};
  assert.throws(()=>checkRun({...envelope,stamp:{...stamp,worker:'different'}},stamp),/source/i);
  assert.throws(()=>checkRun({...envelope,schema:'v0'},stamp),/schema/i);
  assert.throws(()=>checkRun({...envelope,groups:[]},stamp));
});
