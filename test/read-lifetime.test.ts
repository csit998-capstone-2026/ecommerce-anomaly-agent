import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as turn} from 'node:timers/promises';
import {buildDashboard} from '../src/server.ts';
import {createRunStore} from '../src/runtime/run-store.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {makeFixture} from '../src/data/fixtures.ts';
import {diagnoseWithTools,type ReadOnlyDiagnosisTools} from '../src/agent/diagnose.ts';

const input=()=>{
  const {diagnosisCase,observations}=makeFixture('stockout',1);
  return {diagnosisCase,observations,synthetic:true};
};

test('R127/128: early Agent exception closes captured handles and holds one lease until both real reads finish in reverse',async t=>{
  const gates=[Promise.withResolvers<void>(),Promise.withResolvers<void>()];
  t.after(()=>gates.forEach(g=>g.resolve()));
  const signals:(AbortSignal|undefined)[]=[];
  let captured:ReadOnlyDiagnosisTools|undefined;
  let extra:unknown;
  const store=createRunStore(buildDashboard,{maxConcurrent:1,snapshotProvider:(data,version)=>{
    const base=createSnapshotReadTools(data,version);
    const slow=async(_:unknown,signal?:AbortSignal)=>{
      const i=signals.push(signal)-1;
      await gates[i]?.promise;
      return [];
    };
    base.queryMetric=slow;
    for(const r of base.routing!.routes)r.adapter.queryMetric=slow;
    return base;
  },diagnose:async(_,a)=>{
    captured=a;
    for(const route of a.routing!.routes)void Promise.resolve(route.adapter.queryMetric('price')).catch(()=>{});
    try{void Promise.resolve(a.queryMetric('units_sold')).catch(()=>{})}catch(e){extra=e}
    throw Error('Injected early exit');
  }});
  t.after(()=>store.stop());
  await assert.rejects(store.diagnoseNow(input()),/early exit/);
  assert.ok(extra instanceof Error);
  assert.equal(signals.length,2);
  assert.ok(signals.every(s=>s?.aborted));
  assert.throws(()=>captured!.routing!.routes[0].adapter.queryMetric('price'));
  assert.throws(()=>captured!.queryMetric('price'));
  const active=store.operations();
  assert.equal(active.capacity.draining,1);
  assert.equal(active.adapters.active,2);
  assert.deepEqual(active.adapters.physical,{perTask:2,peak:2,blocked:3,deferred:1,draining:2,timeouts:0});
  assert.equal(active.adapters.calls,2);
  gates[1].resolve();
  await turn();
  assert.equal(store.operations().capacity.occupied,1);
  assert.equal(store.operations().adapters.physical.draining,1);
  gates[0].reject(Error('late failed read'));
  await turn();
  const after=store.operations();
  assert.equal(after.capacity.occupied,0);
  assert.equal(after.adapters.active,0);
  assert.equal(after.adapters.physical.draining,0);
  assert.equal(after.adapters.metrics.price.aborted,2);
  assert.equal(after.integrity.checked,0);
  assert.equal(signals.length,2);
});

test('R127: abort interrupts calls omitting their own signal and revokes held handles before work returns',async t=>{
  const entered=Promise.withResolvers<void>();
  const exit=Promise.withResolvers<void>();
  const read=Promise.withResolvers<void>();
  const abort=new AbortController();
  let observed:AbortSignal|undefined;
  let saved:ReadOnlyDiagnosisTools|undefined;
  const store=createRunStore(buildDashboard,{snapshotProvider:(d,v)=>{
    const tools=createSnapshotReadTools(d,v);
    tools.queryMetric=async(_,signal)=>{observed=signal;await read.promise;return []};
    return tools;
  },diagnose:async(_,tools)=>{
    saved=tools;
    void Promise.resolve(tools.queryMetric('visitors')).catch(()=>{});
    entered.resolve();
    await exit.promise;
    throw Error('Abandoned');
  }});
  t.after(()=>{read.resolve();exit.resolve();store.stop()});
  const response=store.diagnoseNow(input(),undefined,abort.signal);
  await entered.promise;
  abort.abort();
  await assert.rejects(response,{status:408});
  assert.ok(observed?.aborted);
  assert.throws(()=>saved!.routing!.routes[0].adapter.queryMetric('visitors'));
  assert.equal(store.operations().adapters.physical.draining,1);
  read.resolve();
  await turn();
  assert.equal(store.operations().capacity.occupied,1);
  assert.equal(store.operations().adapters.active,0);
  exit.resolve();
  await turn();
  assert.equal(store.operations().capacity.occupied,0);
});

test('R129/R130: an optional stock check can time out without allowing a delayed stockout to be published',async t=>{
  const gate=Promise.withResolvers<void>();
  t.after(()=>gate.resolve());
  const store=createRunStore(buildDashboard,{maxConcurrent:1,diagnose:(c,a,o)=>diagnoseWithTools(c,a,{...o,toolTimeoutMs:25}),
    snapshotProvider:(d,v)=>{
      const tools=createSnapshotReadTools(d,v);
      for(const r of tools.routing!.routes){
        const raw=r.adapter.queryMetric;
        r.adapter.queryMetric=(m,s)=>m==='stock_on_hand'?gate.promise.then(()=>raw(m)):raw(m,s);
      }
      return tools;
    }});
  t.after(()=>store.stop());
  const response=await store.diagnoseNow(input());
  assert.equal(response.report.verification.status,'insufficient');
  assert.equal(response.report.observations.some(o=>o.metric==='stock_on_hand'),false);
  const before=JSON.stringify(response);
  const stats=store.operations();
  assert.equal(stats.direct.completed,1);
  assert.equal(stats.direct.timedOut,0);
  assert.equal(stats.capacity.draining,1);
  assert.equal(stats.adapters.physical.timeouts,1);
  gate.resolve();
  await turn();
  assert.equal(store.operations().capacity.draining,0);
  assert.equal(JSON.stringify(response),before);
});
