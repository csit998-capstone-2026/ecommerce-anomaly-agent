import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRunStore} from '../src/runtime/run-store.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {buildDashboard} from '../src/server.ts';
import {confirmationData} from '../scripts/confirmation.ts';
import {alterInput,compareToOriginal,controlFlags,equivalents,aggregate} from '../scripts/invariance-study.ts';

test('R167–170: preserve hypothesis and references under bijections, but withdraw judgement if quantity disappears',async()=>{
  const store=createRunStore(buildDashboard);
  const input=confirmationData().inputs[0],original=structuredClone(input);
  const {report}=await store.diagnoseNow(input);
  assert.ok(report.evidence.length>0&&report.context.items.length>0);
  assert.equal(report.verification.status,'supported');
  const versions=new Set([report.inputVersion]);
  for(const key of equivalents){
    const change=alterInput(input,key);
    assert.deepEqual(input,original);
    assert.ok(!versions.has(versionOf(change.data)));
    versions.add(versionOf(change.data));
    const {report:other}=await store.diagnoseNow(change.data);
    const diff=compareToOriginal(report,other,change);
    const shorter=key==='combined'||key==='rename';
    assert.deepEqual(diff.changed,shorter?['M2']:[]);
    assert.equal(diff.presentationChanged,shorter);
    assert.equal(diff.selectionChanged,false);
    assert.equal(diff.badCitations,false);
    if(key==='combined'){
      assert.notEqual(input.diagnosisCase.storeId,change.data.diagnosisCase.storeId);
      assert.equal(Date.parse(change.data.diagnosisCase.anomalyWindow.start)-Date.parse(input.diagnosisCase.anomalyWindow.start),
        14*86400000);
      assert.notEqual(input.observations[0].observationId,change.data.observations.at(-1)!.observationId);
      assert.equal(input.observations[0].value,change.data.observations.at(-1)!.value);
      assert.equal(change.data.synthetic,true);
    }
  }
  assert.equal(versions.size,5);
  const negative=alterInput(input,'mask');
  const {report:withdrawn}=await store.diagnoseNow(negative.data);
  assert.deepEqual(controlFlags(withdrawn),[]);
  assert.ok(controlFlags(report).length>=2);
  assert.equal(negative.data.observations.filter(o=>o.metric==='paid_orders'&&o.status==='ok').length,
    input.observations.filter(o=>o.metric==='paid_orders'&&o.status==='ok').length);
  store.stop();
});

test('R169/170: per-module comparator catches actual changes, including switched citations and masked decisions',async()=>{
  const store=createRunStore(buildDashboard);
  const input=confirmationData().inputs[0];
  const change=alterInput(input,'reverse');
  const original=(await store.diagnoseNow(input)).report;
  const derived=(await store.diagnoseNow(change.data)).report;
  const changes:Record<string,(r:typeof derived)=>void>={
    M1:r=>{r.trace.find(e=>e.kind==='schedule')!.detail='wrong dependencies'},
    M2:r=>{r.context.items[0].id='rewritten'},
    M3:r=>{r.trace.find(e=>e.kind==='tool_decision')!.decision='block'},
    M4:r=>{r.ranking[0].score+=.00001},
    M5:r=>{r.verification.status='insufficient'},
    business:r=>{r.salesSummary.changeRatio=null},
  };
  for(const [key,changeOne] of Object.entries(changes)){
    const damaged=structuredClone(derived);
    changeOne(damaged);
    assert.deepEqual(compareToOriginal(original,damaged,change).changed,[key]);
  }
  const switched=structuredClone(derived);
  switched.evidence[0].observationIds[0]='foreign-record';
  // This row is cited in full text too. It must break both grounding and the evidence graph.
  const corrupt=compareToOriginal(original,switched,change);
  assert.deepEqual(corrupt.changed,['M2','M4']);
  assert.equal(corrupt.badCitations,true);
  const citation=structuredClone(derived);
  citation.context.items.find(item=>item.mode==='full')!.text+=', foreign-id';
  const broken=compareToOriginal(original,citation,change);
  assert.equal(broken.badCitations,true);
  assert.deepEqual(broken.changed,['M2']);
  const altered=structuredClone(derived);
  altered.context.estimatedTokens+=1;
  const counts=compareToOriginal(original,altered,change);
  assert.deepEqual(counts.changed,[]);assert.equal(counts.lengthChanged,true);
  assert.throws(()=>aggregate([]));
  store.stop();
});
