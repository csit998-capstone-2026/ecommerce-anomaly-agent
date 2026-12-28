import assert from 'node:assert/strict';
import {test} from 'node:test';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {checkSnapshotReads} from '../src/runtime/read-integrity.ts';
import {provider,register,type Condition} from '../scripts/chain/plan.ts';
import {start} from './operator-service.ts';

const blocked:Condition={mode:'blocked',focus:['units_sold'],paired:false};
test('R385–387: reject before ranking or asking a denied path again, no unnecessary query in direct or job mode',async t=>{
  const attempts:string[]=[],events:string[]=[];
  const api=await start(t,{
    snapshotProvider(input,version){
      const x=provider(input,version,blocked,'local');
      for(const {adapter:a} of x.tools.routing.routes){
        const read=a.queryMetric;
        a.queryMetric=(metric,signal)=>{attempts.push(metric);return read(metric,signal)};
      }
      return x.tools;
    },
    diagnose(scope,tools,options){
      return diagnoseWithTools(scope,tools,{...options,onTrace:event=>{
        events.push(event.kind);options?.onTrace?.(event);
      }});
    },
  });
  const {input}=(await register())[0]!;
  const original=await api.finished((await api.submit('reject-approval',input)).data.statusUrl);
  assert.equal(original.status,'failed');assert.equal(original.failureCode,'inconsistent');
  const direct=await api.call('/api/diagnose-dataset',input);
  assert.equal(direct.status,500);assert.equal(direct.data.code,'INCONSISTENT_REPORT');
  assert.deepEqual(attempts,['units_sold','visitors','units_sold','visitors']);
  assert.equal(original.progress.blocked,1);
  assert.equal(original.progress.repairs,1);
  assert.ok(!events.some(k=>['rank','verify','context','stop'].includes(k)));
  assert.equal((await api.call('/api/operations')).data.integrity.rejected,2);
});

test('R386–388: a clean empty batch or denied metric without a prior bad batch does not trip the stop condition',async()=>{
  const {input}=(await register())[0]!;
  for(const missing of [true,false]){
    const copy=structuredClone(input);
    if(missing)copy.observations=copy.observations.filter(o=>o.metric!=='units_sold');
    const {createSnapshotReadTools}=await import('../src/data/snapshot-tools.ts');
    const version=versionOf(copy);
    const live=createSnapshotReadTools(copy,version);
    const {tools,audit}=checkSnapshotReads(copy,version,live);
    const report=await diagnoseWithTools(copy.diagnosisCase,tools,{blockedMetrics:missing?[]:['units_sold']});
    assert.ok(report.queriedMetrics.includes('paid_orders'));
    assert.equal(report.trace.at(-1)?.kind,'stop');
    assert.equal(audit.unresolved,0);
    assert.ok(!report.observations.some(o=>o.metric==='units_sold'));
    assert.equal(audit.empty,missing?1:0);
  }
});

test('R387: a denied retry does not restart a computation-only node even when the nominal repair limit is higher',async()=>{
  const {input}=(await register())[0]!,version=versionOf(input);
  const p=provider(input,version,blocked,'local');
  const {tools,audit}=checkSnapshotReads(input,version,p.tools);
  const events:string[]=[];
  await assert.rejects(diagnoseWithTools(input.diagnosisCase,tools,{maxRepairRounds:4,onTrace:e=>events.push(e.kind)}));
  assert.equal(audit.unresolved,1);
  assert.equal(events.filter(x=>x==='repair').length,1);
  assert.equal(p.events.length,2);
  assert.equal(p.forbidden,0);
});
