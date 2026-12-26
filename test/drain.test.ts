import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as turn} from 'node:timers/promises';
import {buildDashboard} from '../src/server.ts';
import {createRunStore} from '../src/runtime/run-store.ts';
import {makeFixture} from '../src/data/fixtures.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

const sample=()=>{
  const {diagnosisCase,observations}=makeFixture('stockout',1);
  return {diagnosisCase,observations,synthetic:true};
};

test('R131: soft stop permits finishing the existing run and inspection, but no further payload can be admitted',async t=>{
  const gate=Promise.withResolvers<void>(),body=Promise.withResolvers<number>();
  const store=createRunStore(buildDashboard,{maxConcurrent:1,diagnose:async(...args)=>{
    await gate.promise;return diagnoseWithTools(...args);
  }});
  t.after(()=>{gate.resolve();body.resolve(3);store.stop()});
  const first=store.submit(sample(),'first');
  await turn();
  const second=store.submit(sample(),'second');
  const receiving=store.receive(()=>body.promise);
  store.stop();
  assert.equal(store.get(first.runId)?.status,'running');
  assert.equal(store.get(second.runId)?.failureCode,'shutdown');
  assert.throws(()=>store.submit(sample(),'late'),{status:503});
  assert.throws(()=>store.diagnoseNow(sample()),{status:503});
  let calls=0;
  await assert.rejects(store.receive(async()=>{calls++}),{status:503});
  assert.equal(calls,0);
  body.resolve(3);
  await assert.rejects(receiving,{status:503});
  gate.resolve();
  await turn();
  assert.equal(store.get(first.runId)?.status,'completed');
  const stats=store.operations();
  assert.equal(stats.ingress.active,0);
  assert.equal(stats.ingress.failed,1);
  assert.equal(stats.counts.failed,1);
});

test('R132: invalid grace cannot change availability and valid calls return the same shutdown',async t=>{
  const store=createRunStore(buildDashboard);
  t.after(()=>store.stop());
  for(const v of [NaN,1.5,-1,60001,Infinity])assert.throws(()=>store.shutdown(v),RangeError);
  assert.ok((await store.diagnoseNow(sample())).report.verification);
  const first=store.shutdown(0);
  assert.equal(first,store.shutdown(2500));
  assert.deepEqual(await first,{drained:true,pendingTasks:0,pendingReads:0,pendingUploads:0});
});

test('R132/133: wait for the last reader that ignored cancellation even if its Agent already exited',async t=>{
  const gate=Promise.withResolvers<void>(),entered=Promise.withResolvers<void>();
  const store=createRunStore(buildDashboard,{snapshotProvider:(d,v)=>{
    const a=createSnapshotReadTools(d,v);
    a.queryMetric=async()=>{entered.resolve();await gate.promise;return []};
    return a;
  },diagnose:async(_,tools)=>{
    void Promise.resolve(tools.queryMetric('price')).catch(()=>{});
    throw Error('early');
  }});
  t.after(()=>{gate.resolve();store.stop()});
  const r=store.submit(sample(),'first');
  await entered.promise;
  await turn();
  assert.equal(store.get(r.runId)?.status,'failed');
  let settled=false;
  const response=store.shutdown(2000);
  void response.then(()=>{settled=true});
  await turn();
  assert.equal(settled,false);
  gate.resolve();
  assert.deepEqual(await response,{drained:true,pendingTasks:0,pendingReads:0,pendingUploads:0});
  assert.equal(store.get(r.runId)?.failureCode,'execution');
});

test('R133: deadline closes both lanes and describes actual occupancy without endorsing a late return',async t=>{
  const gate=Promise.withResolvers<void>();
  const body=Promise.withResolvers<number>();
  const signals:AbortSignal[]=[];
  const store=createRunStore(buildDashboard,{maxConcurrent:3,diagnose:async(c,tools,o)=>{
    signals.push(o!.signal!);
    await gate.promise;
    return diagnoseWithTools(c,tools,o);
  }});
  t.after(()=>{gate.resolve();body.resolve(1);store.stop()});
  const direct=store.diagnoseNow(sample());
  const abandoned=store.submit(sample(),'older');
  const first=store.submit(sample(),'active');
  await turn();
  store.cancel(abandoned.runId);
  const upload=store.receive(()=>body.promise);
  const directFails=assert.rejects(direct,{status:503,code:'SHUTDOWN'});
  const result=await store.shutdown(5);
  await directFails;
  assert.deepEqual(result,{drained:false,pendingTasks:3,pendingUploads:1,pendingReads:0});
  assert.equal(signals.length,3);
  assert.ok(signals.every(s=>s.aborted));
  assert.equal(store.get(first.runId)?.failureCode,'shutdown');
  assert.equal(store.get(abandoned.runId)?.status,'cancelled');
  assert.equal(store.operations().direct.shutDown,1);
  assert.equal(store.operations().capacity.draining,3);
  gate.resolve();
  body.resolve(3);
  await assert.rejects(upload,{status:503});
  await turn();
  const stats=store.operations();
  assert.equal(stats.capacity.occupied,0);
  assert.equal(stats.counts.failed,1);
  assert.equal(stats.counts.timedOut,0);
  assert.equal(stats.direct.disconnected,0);
  assert.equal(stats.direct.failed,1);
  assert.equal(stats.counts.completed,0);
  assert.equal(store.get(first.runId)?.report,undefined);
  assert.deepEqual(await store.shutdown(100),result);
});
