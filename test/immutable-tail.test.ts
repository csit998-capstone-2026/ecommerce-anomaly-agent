import {test} from 'node:test';
import assert from 'node:assert/strict';
import {casesFor} from '../scripts/market/generate.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {checkSnapshotReads} from '../src/runtime/read-integrity.ts';
import {diagnoseWithTools,type AgentOptions} from '../src/agent/diagnose.ts';
import {sameSnapshot} from '../src/runtime/publication.ts';
import {fixedReview,type Mode,type Audit} from '../scripts/immutable/controller.ts';
import {project} from '../scripts/immutable/project.ts';

const missing=()=>casesFor('confirmation',4)[10]!.input;
function conflict(){
  const d=missing(),p=d.observations.find(x=>x.metric==='units_sold')!;
  d.observations.push({...p,source:'independent',observationId:'second-record',value:p.value!+4});
  return d;
}
async function run(mode:Mode,d=conflict(),options:AgentOptions={}){
  const notes:Audit[]=[];
  const service=fixedReview(mode,a=>notes.push(a));
  const v=versionOf(d);
  const tools=service.snapshotProvider(d,v);
  const {tools:guarded,audit}=checkSnapshotReads(d,v,tools);
  const trace:any[]=[];
  const report=await service.diagnose(d.diagnosisCase,guarded,{
    synthetic:d.synthetic,provenance:d.provenance,...options,onTrace:e=>trace.push(structuredClone(e)),
  });
  assert.equal(notes.length,1);
  assert.deepEqual(trace,report.trace);
  assert.equal(audit.checked,report.queriedMetrics.length);
  assert.ok(sameSnapshot(d,report));
  return {report,info:notes[0]!};
}
test('R472–475: decline decision stays open for a conflicting file, without inventing a fresh sales batch',async()=>{
  const {report:r,info}=await run('project');
  const {report:original}=await run('existing');
  assert.deepEqual(original.queriedMetrics,['units_sold','visitors','units_sold']);
  assert.deepEqual(r.queriedMetrics,['units_sold','visitors']);
  assert.equal(r.verification.salesGap,'conflict');assert.equal(r.verification.status,'insufficient');
  assert.match(r.verification.reason,/同一版本/);
  assert.match(r.verification.reason,/来源/);
  assert.equal(r.trace.filter(x=>x.kind==='tool_result').length,2);
  const blocked=r.trace.find(x=>x.kind==='tool_decision'&&x.decision==='block')!;
  assert.equal(blocked.metric,'units_sold');assert.match(blocked.detail,/同一版本/);
  assert.deepEqual(r.evidence,original.evidence);assert.deepEqual(r.ranking,original.ranking);
  assert.deepEqual([info.halted,info.saved,info.steps],['units_sold',1,1]);
});
test('R474: a future unread branch must survive, even when two rechecks come first',async()=>{
  const d=missing();
  const config={maxFollowUpQueries:5};
  const ordinary=await run('existing',d,config);
  const projected=await run('project',d,config);
  const aggressive=await run('first',d,config);
  assert.equal(ordinary.report.queriedMetrics.at(-1),'promotion_active');
  assert.ok(!aggressive.report.queriedMetrics.includes('promotion_active'));
  assert.deepEqual(projected.report,ordinary.report);
  assert.equal(projected.info.halted,null);
  assert.ok(projected.info.steps>=2);
});
test('R475: exhausted budget, a change in marker or an unqueried proposal cannot acquire a stop decision',async()=>{
  const d=conflict();
  const {report}=await run('existing',d,{maxFollowUpQueries:0});
  const {queriedMetrics:history,observations:rows,diagnosisCase:scope}=report;
  const before=structuredClone(report);
  assert.equal(project(scope,rows,history,'units_sold',1).skip,1);
  for(const budget of [0,11,1.5])assert.equal(project(scope,rows,history,'units_sold',budget).skip,0);
  assert.equal(project(scope,rows,history,'visitors',1).skip,0);
  assert.equal(project(scope,rows,history,'price',1).skip,0);
  assert.equal(project(scope,rows,['units_sold','units_sold'],'units_sold',1).skip,0);
  assert.deepEqual(report,before);
  const service=fixedReview('project');
  assert.throws(()=>service.snapshotProvider(d,'f'.repeat(64)));
});
test('R476: even a matching claimed version on an external adapter is insufficient to enable immutable mode',async()=>{
  const d=conflict(),external=createSnapshotReadTools(d,versionOf(d));
  const service=fixedReview('project');
  const report=await service.diagnose(d.diagnosisCase,external);
  assert.equal(report.queriedMetrics.length,3);
  assert.equal(report.trace.filter(e=>e.decision==='block').length,0);
  const ordinary=await run('existing',missing(),{maxFollowUpQueries:2});
  const guarded=await run('project',missing(),{maxFollowUpQueries:2});
  assert.deepEqual(ordinary.report,guarded.report);
  assert.equal(guarded.info.steps,0);
});
test('R473: do not suppress a recovery or convert a blocked source into a successful read',async()=>{
  const d=conflict(),v=versionOf(d);
  for(const mode of ['damaged','limited']){
    const service=fixedReview('project');
    const tools=service.snapshotProvider(d,v);
    const primary=tools.routing!.routes[0]!.adapter;
    if(mode==='damaged'){
      const normal=primary.queryMetric;
      let once=true;
      primary.queryMetric=(m,s)=>{
        if(once&&m==='units_sold'){once=false;throw Error('read interrupted')}
        return normal(m,s);
      };
    }else tools.queryPolicy=m=>({prerequisiteMet:m!=='visitors',businessRisk:.05});
    const report=await service.diagnose(d.diagnosisCase,checkSnapshotReads(d,v,tools).tools);
    if(mode==='damaged')assert.equal(report.repairRounds,1);
    else assert.ok(!report.queriedMetrics.includes('visitors'));
    assert.equal(report.queriedMetrics.filter(m=>m==='units_sold').length,2);
    assert.doesNotMatch(report.verification.reason,/同一版本/);
  }
});

test('R481: the gate does not retain a previous forecast, read approval or estimated price policy',async()=>{
  const d=missing(),v=versionOf(d),provider=fixedReview('project');
  const good=provider.snapshotProvider(d,v);
  const bad=provider.snapshotProvider(d,v);
  let count=0;
  bad.queryPolicy=m=>({businessRisk:m==='visitors'&&count>0 ? .9 : .05,prerequisiteMet:true});
  const config={onTrace:(e:any)=>{if(e.kind==='tool_result'&&e.metric==='visitors')count++}};
  const rejected=await provider.diagnose(d.diagnosisCase,checkSnapshotReads(d,v,bad).tools,config);
  assert.equal(count,1);
  assert.ok(rejected.trace.some(e=>e.decision==='request_approval'));
  assert.doesNotMatch(rejected.verification.reason,/同一版本/);
  const prices={price:1,promotion_active:1,visitors:20};
  const original=await diagnoseWithTools(d.diagnosisCase,createSnapshotReadTools(d,v),{metricCosts:prices});
  const next=await provider.diagnose(d.diagnosisCase,checkSnapshotReads(d,v,good).tools,{metricCosts:prices});
  assert.deepEqual(next.ranking,original.ranking);
  assert.equal(next.verification.status,original.verification.status);
  assert.deepEqual(new Set(next.queriedMetrics),new Set(original.queriedMetrics));
});
