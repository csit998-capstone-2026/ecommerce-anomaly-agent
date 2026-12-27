import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildDashboard} from '../src/server.ts';
import {createJsonReadOnlyTools,loadBusinessDataset} from '../src/data/json-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {matchesRun} from '../web/runtime-ui.js';

const id='run-12345678-1234-4567-8901-123456789abc',version='3'.repeat(64);
async function build(state='ok'){
  const dataset=await loadBusinessDataset('examples/synthetic-stockout.json');
  const r=await diagnoseWithTools(dataset.diagnosisCase,createJsonReadOnlyTools(dataset));
  const point=r.observations.find(o=>o.metric==='units_sold'&&o.status==='ok')!;
  const original=point.value!;
  // Exercise the HTTP presentation independently of which adapters would have supplied extra rows.
  const add=(fields:Record<string,unknown>)=>r.observations.push({...point,source:'新|仓库,📦',
    observationId:'extra-'+r.observations.length,...fields});
  if(state==='zero')point.value=0;
  if(['stale','partial_stale','conflict'].includes(state))add({sourceUpdatedAt:'2001-01-01T00:00:00Z',value:original+8});
  if(['error','partial'].includes(state))add({status:'error',value:null,sourceUpdatedAt:null,error:'no data'});
  if(['partial','partial_stale','missing','conflict'].includes(state))add({status:'missing',value:null,sourceUpdatedAt:null});
  if(state==='conflict')add({value:original+2});
  if(['missing','error','stale'].includes(state))r.observations.splice(r.observations.indexOf(point),1);
  // Keep all historical references valid. These are consistency checks of paired representations only.
  if(!r.observations.includes(point))r.observations.at(-1)!.observationId=point.observationId;
  const dashboard=buildDashboard(r);
  const job={runId:id,inputVersion:version,status:'completed',...r.diagnosisCase,
    outcome:dashboard.run.outcome,dashboard,report:{...r,...dashboard.run,runId:id,inputVersion:version}};
  const row=dashboard.series.find(day=>day.date===point.observedDate)!;
  return {job,row};
}
const valid=(job:unknown)=>matchesRun(id,job,version);

test('R445: real series preserves zero, missing, error, partial, stale and conflicts and never fills a gap',async()=>{
  for(const state of ['ok','zero','missing','error','partial','stale','partial_stale','conflict']){
    const {job,row}=await build(state);
    assert.equal((row.metricStates as any).units_sold,state==='zero'?'ok':state,state);
    assert.ok(valid(job),state);
    if(state==='zero')assert.equal(row.units_sold,0);
    row.units_sold=row.units_sold===null?0:null;
    assert.equal(valid(job),false,state);
  }
});
test('R446: individual changes to day labels, source totals or observation provenance isolate that response',async()=>{
  const {job}=await build('conflict');assert.ok(valid(job));
  const variants:Record<string,(obj:any)=>void>={
    day:x=>x.dashboard.series[0].date=x.dashboard.series[1].date,
    order:x=>x.dashboard.series.reverse(),added:x=>x.dashboard.series[0].foreign=0,
    metric:x=>delete x.dashboard.series[0].metricStates.units_sold,
    states:x=>x.dashboard.series.find((d:any)=>d.conflictedMetrics).conflictedMetrics=[],
    removed:x=>x.dashboard.series.pop(),extra:x=>x.dashboard.series.push(x.dashboard.series[0]),
    lost:x=>x.dashboard.sources.pop(),doubled:x=>x.dashboard.sources.push(x.dashboard.sources[0]),
    alien:x=>x.dashboard.sources[0].source='unrelated',latest:x=>x.dashboard.sources[0].latestUpdate=null,
    source:x=>x.report.observations[0].source=' ',unit:x=>x.report.observations[0].unit='kg',
    status:x=>x.report.observations[0].status='unknown',late:x=>x.report.observations[0].fetchedAt='2000-01-01T00:00:00Z',
    invalid:x=>x.report.observations[0].observedDate+='x',fraction:x=>x.report.observations.find((o:any)=>o.metric==='units_sold').value=0.5,
    malformed:x=>x.report.observations[0].sourceUpdatedAt=['2020-01-01'],
    instant:x=>x.report.observations[0].fetchedAt='2025-02-30T12:00:00Z',
    window:x=>{x.report.diagnosisCase.baselineWindow.start=x.dashboard.run.baselineWindow.start='2020-02-30'},
    issue:x=>x.dashboard.series=null,unavailable:x=>x.dashboard.sources=[null],
    broken:x=>x.report.observations=[null],unreported:x=>x.dashboard.series[0]=null,
  };
  for(const k of ['records','missing','error','stale','conflicts'])variants[k]=x=>x.dashboard.sources[0][k]++;
  const accepted=[];
  for(const [name,mutate] of Object.entries(variants)){
    const candidate=structuredClone(job);mutate(candidate);if(valid(candidate))accepted.push(name);
  }
  assert.deepEqual(accepted,[]);
});
