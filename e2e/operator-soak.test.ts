import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkTiming} from '../scripts/soak-clock.ts';
import {exerciseService,summarizeSoak,wavePlan} from '../scripts/operator-soak.ts';

test('R163: all 13 business inputs meet all five execution outcomes in the first 780 waves',()=>{
  const pairs=new Set<string>(),inputs=new Set<number>();
  for(let i=0;i<780;i++){
    const row=wavePlan(i);
    pairs.add(row.source+'/'+row.mode);
    inputs.add(row.source);
  }
  assert.equal(inputs.size,13);assert.equal(pairs.size,65);
  assert.deepEqual(wavePlan(780),wavePlan(0));
});

test('real HTTP waves close every phase, distinguish injected outcomes and reject edited measurements',async()=>{
  const rows=await exerciseService({rounds:6,intervalMs:125,localTokenizer:false});
  const timing=checkTiming(rows,125);
  assert.ok(timing.minMonotonicGapMs!>=125);
  assert.ok(timing.minWallGapMs!>=115);
  assert.equal(rows.length,6);
  const result=summarizeSoak(rows);
  assert.equal(result.complete,6);
  assert.equal(result.counters.accepted,24);
  assert.equal(result.counters.completed,14);
  assert.equal(result.counters.cancelled,7);
  assert.equal(result.counters.failed,3);
  assert.equal(result.counters.replayed,36);
  assert.equal(result.counters.expiredKeys,6);
  assert.equal(result.counters.conflicts,6);
  assert.equal(result.counters.rejected,6);
  assert.equal(result.direct.rejected,6);
  assert.equal(result.counters.timedOut,1);
  assert.equal(result.modes.timeout,1);
  assert.equal(result.modes.inconsistent,1);
  assert.equal(result.modes.error,1);
  assert.equal(result.modes.cancel,1);
  assert.equal(result.modes.complete,2);
  assert.equal(result.renewals,0);
  assert.equal(result.peak,1);
  assert.equal(result.cellsCovered,6);
  assert.equal(result.cellsPossible,65);
  assert.equal(result.httpCounted,result.responses-12);
  assert.equal(result.httpRejected,40);
  assert.ok(result.physicalPeak>=1&&result.physicalPeak<=2);
  assert.equal(result.idleChecks,6);
  for(const key of ['responses','httpCounted','httpRejected','activeAtEnd','physicalPeak','adapters','source'] as const){
    const changed=structuredClone(rows);
    changed[3][key]=key==='adapters'?0:changed[3][key]+10;
    assert.throws(()=>summarizeSoak(changed),key);
  }
  const bad=structuredClone(rows);
  bad[2].counts.replayed--;
  assert.throws(()=>summarizeSoak(bad));
  assert.throws(()=>summarizeSoak(rows.slice(1)));
  assert.throws(()=>summarizeSoak([]));
});
