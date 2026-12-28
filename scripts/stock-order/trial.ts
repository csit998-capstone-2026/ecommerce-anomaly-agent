import assert from 'node:assert/strict';
import {buildSupplementPlan,applySupplement,type SupplementPlan} from '../../src/runtime/supplements.ts';
import {businessOutcome} from '../../src/runtime/business-state.ts';
import {diagnoseWithTools,type DiagnosisReport} from '../../src/agent/diagnose.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import {createSnapshotReadTools} from '../../src/data/snapshot-tools.ts';
import {METRIC_UNITS,type Metric} from '../../src/domain/contracts.ts';
import {compareReads,checkScope,type Patch} from '../revision-pairs/cases.ts';
import type {createReviewService} from '../revision-pairs/service.ts';
import type {Sample} from './cases.ts';
import {eligibility,simulateStock} from './branches.js';
import {salesOrder} from './compare.ts';

type Service=Awaited<ReturnType<typeof createReviewService>>;
export type Trial={
  truth:number;order:number[];gap:number[];labels:string[];codes:string;resolved:string;requested:string[];
  after:string;readback:string;revision:string;
};
export type Row={
  arm:Sample['arm'];index:number;fault:Sample['fault'];tier:number;input:string;complete:string;
  status:string;seen:string;before:string;trial:Trial|null;
};
const key:Record<Metric,string>={units_sold:'u',visitors:'v',stock_on_hand:'s',paid_orders:'o',price:'p',promotion_active:'r'};
const letters=Object.fromEntries(Object.entries(key).map(([k,v])=>[v,k]));
const cases=['normal','incomparable','uncertain','joint','stockout','conversion_decline','traffic_decline','price_or_promotion_change'];
const valid=[...cases,...cases.slice(5).map(x=>x+'+stockout')];
const possible=[...valid,...Object.keys(METRIC_UNITS).map(x=>'read:'+x)];
const transcript=(r:DiagnosisReport)=>r.queriedMetrics.map(k=>key[k]).join('');
function label(r:DiagnosisReport){
  if(r.salesSummary.gap||r.salesSummary.changeRatio===null)return 'incomparable';
  if(r.verification.screening?.outcome==='normal')return 'normal';
  if(r.verification.timing?.outcome==='joint')return 'joint';
  if(r.verification.status!=='supported')return 'uncertain';
  const lead=r.verification.initialCause??r.ranking[0]!.cause;
  return lead+(r.verification.laterCause?'+'+r.verification.laterCause:'');
}
function code(values:string[],keys:string[]){
  return values.map(x=>{assert.ok(keys.includes(x));return String.fromCharCode(65+keys.indexOf(x))}).join('');
}
function firstOutside(path:string,seen:string,action:string){
  assert.match(path,/^uv[uvsopr]{0,4}$/);
  const missing=[...path].find(k=>!seen.includes(k));
  return missing?'read:'+letters[missing]:action;
}
export function decode(t:Trial,wire=t.codes){
  assert.match(wire,/^[A-Z]{64}$/);
  return [...wire].map(c=>{const value=t.labels[c.charCodeAt(0)-65];assert.ok(value);return value});
}
function facts(s:Sample){
  const {arm,index,fault,tier}=s;
  return {arm,index,fault,tier,input:versionOf(s.input),complete:versionOf(s.complete)};
}
function original(s:Sample){
  const counts=s.dates.map(d=>{
    const rows=s.complete.observations.filter(o=>o.observedDate===d&&o.metric==='stock_on_hand');
    assert.ok(rows.length===1&&rows[0]!.status==='ok'&&Number.isSafeInteger(rows[0]!.value));
    return rows[0]!.value!;
  });
  assert.equal(counts.length,6);
  return {counts,truth:counts.reduce((v,y,i)=>v+(y===0?2**i:0),0)};
}
function patch(s:Sample,plan:SupplementPlan,values:number[]):Patch{
  const stamp=s.input.diagnosisCase.anomalyWindow.end;
  return {source:'独立日结核查',sourceUpdatedAt:stamp+'T22:30:00Z',fetchedAt:stamp+'T23:00:00Z',
    entries:plan.slots.map(({metric,observedDate})=>({metric,observedDate,value:values[s.dates.indexOf(observedDate)]!}))};
}
export function auditSample(s:Sample,row:Row){
  const {status,seen,before,trial:t,...base}=row;
  assert.deepEqual(base,facts(s));
  assert.ok(valid.includes(before));
  assert.match(seen,/^uv[uvsopr]{0,4}$/);
  if(!t){
    assert.equal(status,status==='screen'?'screen':'unread');
    if(status==='screen')assert.ok(['normal','incomparable'].includes(before));
    else assert.ok(!seen.includes('s'));
    return;
  }
  assert.equal(status,'ok');
  assert.ok(seen.includes('s')&&!['normal','incomparable'].includes(before));
  assert.match(t.revision,/^[a-f0-9]{64}$/);assert.notEqual(t.revision,row.input);
  assert.equal(t.truth,original(s).truth);
  assert.deepEqual([...t.order].sort(),[0,1,2,3,4,5]);
  assert.deepEqual(t.gap,salesOrder(s.input,s.dates));
  const choices=decode(t),complete=decode(t,t.resolved);
  assert.deepEqual(t.labels,[...new Set([...choices,...complete])].sort());
  assert.equal(t.requested.length,64);
  for(let i=0;i<64;i++){
    assert.ok(valid.includes(complete[i]!)&&possible.includes(choices[i]!));
    assert.equal(choices[i],firstOutside(t.requested[i]!,seen,complete[i]!));
  }
  assert.equal(t.after,complete[t.truth]);assert.equal(t.readback,t.requested[t.truth]);
}
// The search receives the published report only. The scoring oracle may then
// see the previously hidden measurements, including new metrics if required.
export async function evaluate(api:Service,s:Sample):Promise<Row>{
  const parent=await api.diagnose(s.input),r=parent.report;
  const plan:SupplementPlan=parent.supplementPlan;
  compareReads(s.input,r,plan);
  const seen=transcript(r),status=eligibility(r,plan);
  const row:Row={...facts(s),status,seen,before:label(r),trial:null};
  if(status!=='ok'){auditSample(s,row);return row}
  const {actions,dates}=await simulateStock({diagnoseWithTools,businessOutcome,buildSupplementPlan},r);
  assert.deepEqual(s.dates,dates);
  const gap=salesOrder(r,dates),order=plan.slots.map(x=>dates.indexOf(x.observedDate));
  const requested:string[]=[],complete:string[]=[];
  const {counts,truth}=original(s);
  for(let m=0;m<64;m++){
    const values=m===truth?counts:s.dates.map((_,d)=>m&(1<<d)?0:311+d*13+m);
    const fixed=applySupplement(s.input,plan,patch(s,plan,values));
    const report=await diagnoseWithTools(fixed.diagnosisCase,createSnapshotReadTools(fixed,versionOf(fixed)));
    const name=label(report),path=transcript(report);
    assert.equal(report.repairRounds,0);
    assert.equal(actions[m],firstOutside(path,seen,name),s.arm+' '+s.index+' mask '+m);
    requested.push(path);complete.push(name);
  }
  const change=patch(s,plan,counts),updated=applySupplement(s.input,plan,change);
  checkScope(s.input,updated,plan,change);
  const {job}=await api.amend(parent,change);
  compareReads(updated,job.report,job.supplementPlan);
  assert.equal(job.inputVersion,versionOf(updated));
  const full=await diagnoseWithTools(s.complete.diagnosisCase,createSnapshotReadTools(s.complete,row.complete));
  assert.deepEqual([label(full),transcript(full)],[label(job.report),transcript(job.report)]);
  const labels=[...new Set<string>([...actions,...complete])].sort();
  row.trial={truth,order,gap,labels,codes:code(actions,labels),resolved:code(complete,labels),requested,
    after:label(job.report),readback:transcript(job.report),revision:job.inputVersion};
  auditSample(s,row);return row;
}
