import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createReviewService} from '../scripts/revision-pairs/service.ts';
import {auditRun} from '../scripts/stock-study.ts';
import {knownDayCase} from '../scripts/stock-order/cases.ts';
import {auditSample,evaluate,decode} from '../scripts/stock-order/trial.ts';

test('I08–15 actual HTTP revisions, complete controls and first new metric agree; corrupt worlds or hidden values fail',async()=>{
  const api=await createReviewService();
  try{
    const sample=knownDayCase(5);
    const raw=await evaluate(api,sample);
    assert.equal(raw.status,'ok');
    const tests=raw.trial!;
    assert.equal(tests.truth,63);assert.equal(tests.requested.length,64);
    const worlds=decode(tests);
    assert.equal(worlds.length,64);
    assert.equal(worlds[63],tests.after);
    auditSample(sample,raw);
    const stats=await api.check();
    assert.deepEqual([stats.completed,stats.revisions,stats.conflicts,stats.replayed,stats.preconditionFailed,stats.repairs],
      [2,1,1,2,1,0]);
    const trial={rows:[raw],service:stats};
    assert.doesNotThrow(()=>auditRun(trial,[sample]));
    assert.throws(()=>auditRun(trial,[sample,sample]));
    assert.throws(()=>auditRun({rows:[raw,raw],service:stats},[sample,sample]));
    for(const key of Object.keys(stats))
      assert.throws(()=>auditRun({...trial,service:{...stats,[key]:-1}},[sample]));
    for(const edits of [{truth:62},{codes:tests.codes.slice(1)},{requested:Array(64).fill('s')},
      {requested:tests.requested.map((x:string,i:number)=>i===63?'uvpr':x)},
      {order:[1,1,2,3,4,5]},{after:'tampered'},{labels:['made-up']}])
      assert.throws(()=>auditSample(sample,{...raw,trial:{...tests,...edits}}));
    const edited=structuredClone(sample);
    edited.complete.observations[0]!.value=42;
    assert.throws(()=>auditSample(edited,raw));
  }finally{await api.close()}
});
