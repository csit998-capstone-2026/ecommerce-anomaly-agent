import { hash } from 'node:crypto';
import type { DiagnosisReport } from '../agent/diagnose.ts';
import type { BusinessDataset } from '../data/json-tools.ts';
import { acceptBusinessInput } from './intake.ts';
import { METRIC_UNITS,type DateWindow,type Metric,type Observation } from '../domain/contracts.ts';
import { predatesObservedDay } from '../algorithms/daily-observations.ts';
import { dailyProjection } from './measurements.ts';
import { HttpRequestError } from './requests.ts';
import type { BusinessOutcome } from './business-state.ts';

const DAY=86400000, MAX_BATCH=60;
const gapExample='cd850bf71db9c5f9f483bd81948cc398ac963da46f0918f6f30e2540c5cf1e00';
const days=(window:DateWindow)=>1+Math.round((Date.parse(window.end)-Date.parse(window.start))/DAY);
const priorities=['onset','sales','detail'] as const;
type Slot={
  metric:Metric;observedDate:string;window:'anomaly'|'baseline';
  reason:'absent'|'missing'|'error'|'stale';priority:typeof priorities[number];
};
type Entry=Pick<Slot,'metric'|'observedDate'>&{value:number};
type Change={source:string;sourceUpdatedAt:string;fetchedAt:string;entries:Entry[]};
export interface SupplementPlan {
  total:number;
  slots:Slot[];
  conflicts:Pick<Slot,'metric'|'observedDate'>[];
  conflictCount:number;
  bulkRequired:boolean;
  demo?:Change;
}
export interface Revision {
  parentRunId:string;
  parentVersion:string;
  sequence:number;
  previous:{outcome:BusinessOutcome;changeRatio:number|null;cause:string|null;missing:number};
  changes:Slot[];
}

/** Only explore days in the two business windows and metrics handed to this report.
 * Never read other fields from the original input while producing a suggestion. */
export function buildSupplementPlan(report:DiagnosisReport,inputVersion:string):SupplementPlan{
  const {anomalyWindow,baselineWindow}=report.diagnosisCase;
  const bulkRequired=Math.max(days(anomalyWindow),days(baselineWindow))>366;
  const plan:SupplementPlan={slots:[],total:0,conflicts:[],conflictCount:0,bulkRequired};
  if(bulkRequired)return plan;
  const {series}=dailyProjection(report.observations);
  const byDate=new Map(series.map(day=>[day.date,day.metricStates as Record<Metric,string>]));
  const timing=report.verification.timingGap;
  const checked=new Set(report.queriedMetrics);
  for(const [window,period] of [['anomaly',anomalyWindow],['baseline',baselineWindow]] as const){
    for(let t=Date.parse(period.start);t<=Date.parse(period.end);t+=DAY){
      const observedDate=new Date(t).toISOString().slice(0,10);
      for(const metric of checked){
        const state=byDate.get(observedDate)?.[metric]??'absent';
        if(state==='conflict'){
          plan.conflictCount++;
          if(plan.conflicts.length<5)plan.conflicts.push({metric,observedDate});
          continue;
        }
        if(state!=='absent'&&state!=='missing'&&state!=='error'&&state!=='stale')continue;
        const onset=timing?.day===observedDate&&(timing.metrics?timing.metrics.some(m=>m===metric):
          timing.cause==='stockout'?metric==='stock_on_hand':metric==='price'||metric==='promotion_active');
        plan.slots.push({metric,observedDate,reason:state,window,
          priority:onset?'onset':metric==='units_sold'?'sales':'detail'});
      }
    }
  }
  plan.total=plan.slots.length;
  plan.slots=plan.slots.sort((a,b)=>priorities.indexOf(a.priority)-priorities.indexOf(b.priority)).slice(0,MAX_BATCH);
  // A pedagogical counterfactual only for the exact bundled input. No merchant value is guessed.
  if(report.synthetic===true&&inputVersion===gapExample&&plan.slots.some(x=>x.metric==='price'&&x.observedDate==='2024-11-04')){
    plan.demo={source:'合成补查示例',sourceUpdatedAt:'2024-11-04T22:15:00Z',fetchedAt:'2024-11-04T23:59:00Z',
      entries:[{metric:'price',observedDate:'2024-11-04',value:415}]};
  }
  return plan;
}

function exact(input:unknown,keys:string[]):boolean{
  return !!input&&typeof input==='object'&&!Array.isArray(input)&&
    Object.keys(input).length===keys.length&&keys.every(key=>Object.hasOwn(input,key));
}
const invalid=():never=>{throw new HttpRequestError(422,'Invalid supplemental measurements',undefined,'BAD_SUPPLEMENT');};

export function changedSlots(plan:SupplementPlan,body:unknown):Slot[]{
  if(!exact(body,['source','sourceUpdatedAt','fetchedAt','entries']))return invalid();
  const patch=body as Change;
  if(typeof patch.source!=='string'||!patch.source.trim()||patch.source.length>128||/[\u0000-\u001f\u007f]/.test(patch.source)||
    typeof patch.sourceUpdatedAt!=='string'||typeof patch.fetchedAt!=='string'||
    !Array.isArray(patch.entries)||!patch.entries.length||patch.entries.length>MAX_BATCH)return invalid();
  const selected=new Set<Slot>();
  for(const change of patch.entries){
    if(!exact(change,['metric','observedDate','value'])||!Number.isFinite(change.value)||change.value<0||
        change.value>Number.MAX_SAFE_INTEGER)return invalid();
    const position=plan.slots.find(x=>x.metric===change.metric&&x.observedDate===change.observedDate);
    if(!position||selected.has(position))return invalid();
    selected.add(position);
  }
  return plan.slots.filter(x=>selected.has(x));
}

export function applySupplement(input:BusinessDataset,plan:SupplementPlan,body:unknown):BusinessDataset{
  const selected=changedSlots(plan,body);
  const change=body as Change;
  const result=structuredClone(input);
  const {schemaVersion,caseId,storeId,skuId}=result.diagnosisCase;
  for(const {metric,observedDate} of selected){
    const value=change.entries.find(e=>e.metric===metric&&e.observedDate===observedDate)!.value;
    const source=change.source.trim();
    const existing=result.observations.filter(r=>r.metric===metric&&r.observedDate===observedDate);
    if(existing.some(r=>r.status==='ok'&&!predatesObservedDay(r)))return invalid();
    const prior=existing.find(r=>r.source===source);
    const fresh={schemaVersion,caseId,storeId,skuId,metric,observedDate,source,
      sourceUpdatedAt:change.sourceUpdatedAt,fetchedAt:change.fetchedAt,value,unit:METRIC_UNITS[metric]};
    const row:Observation={...fresh,status:'ok',observationId:'supplement-'+hash('sha256',JSON.stringify(fresh))};
    if(predatesObservedDay(row))return invalid();
    if(prior)result.observations[result.observations.indexOf(prior)]=row;
    else result.observations.push(row);
  }
  if(Buffer.byteLength(JSON.stringify(result))>1024*1024)throw new HttpRequestError(413,'Revised input exceeds 1 MiB');
  try{return acceptBusinessInput(result);}
  catch{return invalid();}
}
