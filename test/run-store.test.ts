import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {buildDashboard} from '../src/server.ts';
import {createRunStore} from '../src/runtime/run-store.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {makeFixture} from '../src/data/fixtures.ts';
import {validateBusinessDataset} from '../src/data/json-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

function sample() {
  const {diagnosisCase,observations}=makeFixture('stockout',0);
  return {diagnosisCase,observations,synthetic:true};
}
async function finish(store:ReturnType<typeof createRunStore>,id:string){
  for(let n=0;n<400;n++){
    const record=store.get(id);
    assert.ok(record);
    if(record.finishedAt)return record;
    await delay(5);
  }
  throw new Error('store task timeout');
}

test('R3: bounded key registry applies backpressure without evicting live receipts', async()=>{
  const store=createRunStore(buildDashboard,{maxRecords:1,maxKeys:2,keyRetentionMs:1000});
  const data=sample();
  const a=store.submit(data,'first');
  await finish(store,a.runId);
  const b=store.submit(data,'second');
  await finish(store,b.runId);
  assert.throws(()=>store.submit(data,'third'),{status:429});
  assert.equal(store.submit(data,'second').runId,b.runId);
  assert.throws(()=>store.submit(data,'first'),{status:410});
  assert.throws(()=>createRunStore(buildDashboard,{maxRecords:3,maxKeys:2}));
});
test('R1: expiry is measured from a terminal decision, retained jobs replay even after the window',async()=>{
  const store=createRunStore(buildDashboard,{maxRecords:1,keyRetentionMs:8});
  const data=sample();
  const a=store.submit(data,'alpha');
  await finish(store,a.runId);await delay(20);
  assert.equal(store.submit(data,'alpha').runId,a.runId);
  await finish(store,store.submit(data,'beta').runId);
  assert.notEqual(store.submit(data,'alpha').runId,a.runId);
});

test('R6: caller mutation after enqueue cannot switch the job to another input',async()=>{
  const store=createRunStore(buildDashboard);
  const input=sample(),first=structuredClone(input);
  const task=store.submit(input,'immutable');
  input.observations[0]!.value=111111;
  input.diagnosisCase.skuId='modified';
  const result=await finish(store,task.runId);
  assert.equal(result.status,'completed');
  assert.equal(result.inputVersion,versionOf(first));
  assert.equal(result.report?.diagnosisCase.skuId,first.diagnosisCase.skuId);
  assert.notEqual(result.report?.observations[0]?.value,111111);
});
test('R6: reject inconsistent summaries and in-scope observation substitution',async()=>{
  for(const changed of ['summary','observation','scope','evidence']){
    const store=createRunStore(buildDashboard,{diagnose:async(...args)=>{
      const r=await diagnoseWithTools(...args);
      if(changed==='summary')r.salesSummary.changeRatio=0.111;
      if(changed==='observation')r.observations[0]!.value=7654321;
      if(changed==='scope')r.diagnosisCase.anomalyWindow.end='2099-01-01';
      if(changed==='evidence')r.evidence[0]!.observationIds.push('missing-record');
      return r;
    }});
    const r=await finish(store,store.submit(sample()).runId);
    assert.equal(r.failureCode,'inconsistent',changed);
    assert.equal(r.report,undefined);
  }
});
test('R2: invalid metric representations, unsafe counts and unreasonable nesting are rejected',()=>{
  const bad=sample();
  const unit=bad.observations.find(o=>o.metric==='units_sold')!;
  unit.metric=['units_sold'] as any;
  assert.throws(()=>validateBusinessDataset(bad));
  unit.metric='units_sold';unit.value=Number.MAX_SAFE_INTEGER+1;
  assert.throws(()=>validateBusinessDataset(bad));
  const payload:any=sample();let extra=payload;
  for(let i=0;i<60;i++){extra.nested={};extra=extra.nested;}
  assert.throws(()=>versionOf(payload),{status:400});
});
test('R5: a cancelled queued job never contributes to execution latency, counts conserve jobs',async()=>{
  const s=createRunStore(buildDashboard);
  const a=s.submit(sample()),b=s.submit(sample());
  s.cancel(a.runId);
  await finish(s,b.runId);
  const {counts,capacity,latency}=s.operations();
  assert.equal(latency.run.samples,1);
  assert.equal(counts.accepted,counts.completed+counts.cancelled+counts.failed+capacity.running+capacity.queued);
  assert.equal(capacity.peak,1);
});

test('R9: queue deadline does not count queue wait as run time or launch after capacity returns',async()=>{
  const gate=Promise.withResolvers<void>();
  let invocations=0;
  const store=createRunStore(buildDashboard,{maxConcurrent:1,queueTimeoutMs:80,runTimeoutMs:5000,diagnose:async(...args)=>{
    invocations++;
    await gate.promise;
    return diagnoseWithTools(...args);
  }});
  try{
    const first=store.submit(sample(),'a');
    const next=store.submit(sample(),'b');
    await delay(150);
    const timed=store.get(next.runId)!;
    assert.equal(timed.failureCode,'queue_deadline');
    assert.equal(timed.elapsedMs,null);
    assert.equal(store.submit(sample(),'b').status,'failed');
    assert.equal(store.operations().counts.queueTimedOut,1);
    assert.equal(store.operations().latency.run.samples,0);
    gate.resolve();
    assert.equal((await finish(store,first.runId)).status,'completed');
    assert.equal(invocations,1);
    assert.equal(store.operations().capacity.queued,0);
    assert.equal(store.operations().latency.run.samples,1);
    assert.throws(()=>createRunStore(buildDashboard,{queueTimeoutMs:0}));
  }finally{gate.resolve();store.stop();}
});

test('R10: neither receipt nor GET exposes mutable internal references',async()=>{
  const store=createRunStore(buildDashboard);
  const queued=store.submit(sample(),'snapshot');
  const item=await finish(store,queued.runId);
  const original=JSON.stringify(item);
  const history=store.list();
  for(const obj of [queued.sourceDeclaration,history.runs[0].sourceDeclaration,item.report?.sourceDeclaration]){
    try{obj!.synthetic=false;}catch{}
  }
  try{item.report!.verification.reason='injected';}catch{}
  try{item.dashboard!.run.figures.stock.zeroDays=8888;}catch{}
  try{item.report!.ranking[0].score=2;}catch{}
  assert.equal(JSON.stringify(store.get(queued.runId)),original);
});

test('R10: prevent mismatched citation direction, source declaration, query trace or context from entering the report',async()=>{
  const changes={
    source:r=>{r.synthetic=false;},provenance:r=>{r.provenance='unrelated'},
    reversed:r=>{r.evidence[0].polarity=r.evidence[0].polarity==='supports'?'contradicts':'supports'},
    swapped:r=>{r.evidence[0].cause='price_or_promotion_change'},
    citation:r=>{r.context.items[0].id='ev-stockout-644'},
    text:r=>{r.context.items[0].text='not part of the evidence'},
    tokens:r=>{r.context.estimatedTokens=999999},
    chronology:r=>{r.queriedMetrics.push('visitors')},
    ranking:r=>{r.ranking[0].score=Infinity},
    score:r=>{r.ranking[0].score=.042},
  } satisfies Record<string,(r:Awaited<ReturnType<typeof diagnoseWithTools>>)=>void>;
  for(const [field,change] of Object.entries(changes)){
    const store=createRunStore(buildDashboard,{diagnose:async(...args)=>{
      const result=await diagnoseWithTools(...args);change(result);return result;
    }});
    const record=await finish(store,store.submit(sample()).runId);
    assert.equal(record.failureCode,'inconsistent',field);
    assert.ok(!record.report&&!record.dashboard);
  }
});
