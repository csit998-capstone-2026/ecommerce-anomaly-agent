import assert from 'node:assert/strict';
import {test} from 'node:test';
import {start} from './operator-service.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

const change=(value=415)=>({
  source:'演示核对清单',sourceUpdatedAt:'2024-11-04T22:15:00Z',fetchedAt:'2024-11-04T23:59:00Z',
  entries:[{metric:'price',observedDate:'2024-11-04',value}]
});

test('R13-R17: version-bound proposal, one successor, immutable parent and evidence re-evaluation',async t=>{
  const {base,call,submit,finished}=await start(t);
  const input=(await call('/api/datasets/examples/gap')).data;
  const parent=await finished((await submit('original',input)).data.statusUrl);
  const path='/api/runs/'+parent.runId;
  const version={'X-Input-Version':parent.inputVersion};
  const post=path+'/supplements',preview=post+'/preview';
  assert.equal(parent.outcome,'uncertain');
  assert.equal(parent.supplementPlan.total,1);
  assert.equal((await call(preview,change())).status,428);
  assert.equal((await call(preview,change(),{'X-Input-Version':'stale'})).status,412);
  assert.equal((await call(preview,{...change(),skuId:'other'},version)).status,422);
  const prep=await call(preview,change(),version);
  assert.equal(prep.status,200);
  assert.equal(prep.data.changes.length,1);
  assert.match(prep.data.inputVersion,/^[a-f0-9]{64}$/);
  assert.notEqual(prep.data.inputVersion,parent.inputVersion);
  assert.doesNotMatch(JSON.stringify(prep.data),/observationId|export-price|演示核对清单/);
  assert.equal((await call('/api/runs')).data.count,1);
  const headers={...version,'X-Revision-Version':prep.data.inputVersion,'Idempotency-Key':'review'};
  assert.equal((await call(post,change(),version)).status,428);
  assert.equal((await call(post,change(430),headers)).status,412);
  const copies=await Promise.all(Array.from({length:6},()=>call(post,change(),headers)));
  assert.ok(copies.every(r=>r.status===202));
  assert.equal(copies.filter(r=>r.data.replayed===false).length,1);
  assert.equal(new Set(copies.map(r=>r.data.runId)).size,1);
  const child=await finished(copies[0].data.statusUrl);
  assert.equal(child.outcome,'investigate');
  assert.equal(child.report.verification.timing.outcome,'before_offer');
  assert.equal(child.report.revision.parentRunId,parent.runId);
  assert.equal(child.report.revision.parentVersion,parent.inputVersion);
  assert.equal(child.report.revision.previous.outcome,'uncertain');
  assert.equal(child.report.revision.sequence,1);
  assert.equal(child.report.revision.changes[0].observedDate,'2024-11-04');
  assert.equal(child.supplementPlan.total,0);
  assert.equal(child.inputVersion,prep.data.inputVersion);
  assert.equal((await call(path)).data.successorRunId,child.runId);
  assert.deepEqual((await call(path+'/report')).data,parent.report);
  assert.equal((await call(post,change(450),headers)).status,409);
  assert.equal((await submit('review',input)).status,409);
  const competing=await call(post,change(),{...headers,'Idempotency-Key':'different'});
  assert.equal(competing.status,409);
  assert.equal(competing.data.code,'HAS_SUCCESSOR');
  const answer=(await call('/api/assistant/messages',{runId:child.runId,message:'为什么销量下降？'})).data;
  assert.match(answer.answer,/先降/);
  const ask=(runId:string)=>call('/api/assistant/messages',{runId,message:'补查后结论有什么变化？'});
  const old=(await ask(parent.runId)).data;
  assert.match(old.answer,/原始诊断/);
  const revised=(await ask(child.runId)).data;
  assert.match(revised.answer,/第 1 次.*2024-11-04.*商品价格.*暂不归因.*有优先排查方向/);
  assert.doesNotMatch(revised.answer,/演示核对清单|undefined|\d{10}/);
  assert.deepEqual(revised.referenceIds,[]);
  assert.equal(child.report.revision.previous.cause,null);
  const records=(await call('/api/runs')).data;
  assert.equal(records.count,2);
  assert.equal(records.runs[0].parentRunId,parent.runId);
  assert.equal(records.runs[0].revisionNumber,1);
  const ops=(await call('/api/operations')).data;
  assert.equal(ops.counts.revisions,1);
  assert.equal(ops.counts.replayed,5);
  const revisionBrief=await fetch(base+'/api/runs/'+child.runId+'/brief');
  assert.match(await revisionBrief.text(),/补查复核/);
});

test('R16: a cancelled child never blocks a new follow-up and retry survives parent eviction',async t=>{
  let starts=0;
  const gate=Promise.withResolvers<void>();
  t.after(()=>gate.resolve());
  const {call,submit,finished}=await start(t,{maxConcurrent:1,maxRecords:2,diagnose:async(...args)=>{
    if(++starts===2)await gate.promise;
    return diagnoseWithTools(...args);
  }});
  const input=(await call('/api/datasets/examples/gap')).data;
  const receipt=(await submit('first',input)).data;
  const parent=await finished(receipt.statusUrl);
  const version={'X-Input-Version':parent.inputVersion};
  const path=receipt.statusUrl+'/supplements';
  const preview=await call(path+'/preview',change(),version);
  assert.equal(preview.status,200);
  const publish=(key:string)=>call(path,change(),{...version,'Idempotency-Key':key,
    'X-Revision-Version':preview.data.inputVersion});
  const child=(await publish('second')).data;
  assert.equal((await call(child.statusUrl+'/cancel',{})).data.status,'cancelled');
  assert.equal((await call(receipt.statusUrl)).data.successorRunId,undefined);
  assert.equal((await publish('second')).data.status,'cancelled');
  const accepted=(await publish('third')).data;
  gate.resolve();
  assert.equal((await finished(accepted.statusUrl)).outcome,'investigate');
  assert.equal((await call(receipt.statusUrl)).status,404);
  const same=await publish('third');
  assert.equal(same.status,202);
  assert.equal(same.data.runId,accepted.runId);
  assert.equal(same.data.replayed,true);
  assert.equal((await publish('fourth')).status,404);
  assert.equal(starts,3);
});

test('R16: competing versions cannot branch one parent, even with distinct idempotency keys',async t=>{
  const {call,submit,finished}=await start(t);
  const parent=await finished((await submit('base',(await call('/api/datasets/examples/gap')).data)).data.statusUrl);
  const version={'X-Input-Version':parent.inputVersion};
  const path='/api/runs/'+parent.runId+'/supplements';
  const inputs=[415,517.89].map(change);
  const previews=await Promise.all(inputs.map(data=>call(path+'/preview',data,version)));
  assert.deepEqual(previews.map(p=>p.status),[200,200]);
  const results=await Promise.all(inputs.map((data,i)=>call(path,data,{...version,
    'Idempotency-Key':'attempt-'+i,'X-Revision-Version':previews[i].data.inputVersion})));
  assert.deepEqual(results.map(r=>r.status).sort(),[202,409]);
  const created=results.find(r=>r.status===202)!;
  assert.equal((await finished(created.data.statusUrl)).status,'completed');
  assert.equal((await call('/api/runs')).data.count,2);
});
