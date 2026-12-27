import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compareReport,packetSummary,stressPackets,selectDefault} from '../scripts/packet-study.ts';
import {loadBusinessDataset,createJsonReadOnlyTools} from '../src/data/json-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

test('R218–220: compare the same frozen evidence and measure the complete standalone dictionary',async()=>{
  const input=await loadBusinessDataset('data/mock-v1/files/examples/sample-02.json');
  const report=await diagnoseWithTools(input.diagnosisCase,createJsonReadOnlyTools(input));
  const before=structuredClone(report);
  const first=compareReport(report,1,1,s=>s.length);
  const other=compareReport({...report,evidence:[]},2,2,s=>s.length);
  assert.deepEqual(before,report);
  const s=packetSummary([first,other]);
  assert.equal(s.reports,2);assert.equal(s.emptySources,1);
  assert.equal(s.eligibleBoth,1);
  assert.equal(s.full.raw.standalone,s.full.raw.body);
  assert.ok(s.full.ordinal.standalone!>s.full.ordinal.body);
  assert.equal(s.full.pointer.standalone,null);
  assert.equal(s.full.mixed.renamedChanges,0);
  assert.equal(s.profiles.total,2);
  assert.equal(s.budgets.length,4);
  assert.ok(s.budgets.every(b=>b.ordinal.none>=1&&b.raw.overflows===0));
  assert.throws(()=>packetSummary([first,first]));
  const invalid=structuredClone(first);
  invalid.mixed.choices[0].tokens=99999;
  assert.throws(()=>packetSummary([invalid]));
  assert.equal(selectDefault({both:5,cost:500,leadLost:0,bothLost:0},{both:5,cost:700}),'mixed');
  for(const fault of [{cost:700},{leadLost:1},{bothLost:1},{both:4}]){
    assert.equal(selectDefault({both:5,cost:500,leadLost:0,bothLost:0,...fault},{both:5,cost:700}),'ordinal');
  }
});
test('R220: fragmentation controls hold row count fixed, including the mixed pattern',()=>{
  const stress=stressPackets(s=>s.length);
  assert.equal(stress.length,9);
  assert.equal(new Set(stress.map(row=>row.size+'/'+row.pattern)).size,9);
  assert.ok(stress.every(row=>row.refs===45));
  const cont=stress.find(r=>r.pattern==='contiguous'&&r.size===20)!;
  const alt=stress.find(r=>r.pattern==='alternating'&&r.size===20)!;
  assert.equal(cont.ordinal,alt.ordinal-4);
  assert.ok(cont.range<alt.range);
  assert.ok(stress.every(r=>r.standalone>=r.mixed));
});
