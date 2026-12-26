import { validateBusinessDataset,type BusinessDataset } from '../data/json-tools.ts';
import { validateDiagnosisCase,validateObservation } from '../domain/validation.ts';
import { METRIC_UNITS,type Metric,type Observation,type DateWindow } from '../domain/contracts.ts';
import { predatesObservedDay } from '../algorithms/daily-observations.ts';
import { HttpRequestError } from './requests.ts';
import { importReadiness } from './business-state.ts';
import { dailyProjection } from './measurements.ts';

const metrics=Object.keys(METRIC_UNITS) as Metric[];
const day=86_400_000;
const iso=(ms:number)=>new Date(ms).toISOString().slice(0,10);
const count=(window:DateWindow)=>1+Math.round((Date.parse(window.end)-Date.parse(window.start))/day);
type Issue={row?:number;related?:number;field:string;code:string};
export class IntakeError extends HttpRequestError {
  readonly issue:Issue;
  constructor(issue:Issue){
    super(400,'Invalid business dataset',undefined,'INVALID_DATASET');
    this.issue=issue;
  }
}
const text=(v:unknown)=>typeof v==='string'&&v.trim().length>0;

// Keep the domain validator as the acceptance authority. Only derive a safe hint on rejection.
// All field names and codes below are constants, never raw input or an exception message.
function locate(raw:unknown):Issue{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return {field:'dataset',code:'structure'};
  const {diagnosisCase:scope,observations,synthetic,provenance}=raw as BusinessDataset;
  if(!scope||typeof scope!=='object')return {field:'diagnosisCase',code:'structure'};
  if(synthetic!==undefined&&typeof synthetic!=='boolean')return {field:'synthetic',code:'declaration'};
  if(provenance!==undefined&&!text(provenance))return {field:'provenance',code:'declaration'};
  if(!Array.isArray(observations))return {field:'observations',code:'structure'};
  if(scope.schemaVersion!==1)return {field:'schemaVersion',code:'version'};
  for(const field of ['caseId','storeId','skuId'] as const)if(!text(scope[field]))return {field,code:'required'};
  try{validateDiagnosisCase(scope)}catch{return {field:'diagnosisCase',code:'period'}}
  const ids=new Map<string,number>(),logical=new Map<string,number>();
  for(const [i,item] of observations.entries()){
    const row=i+1;
    try{validateObservation(scope,item)}catch{
      if(!item||typeof item!=='object')return {field:'observations',code:'structure',row};
      if(item.schemaVersion!==1)return {field:'schemaVersion',code:'version',row};
      for(const field of ['observationId','source'] as const)if(!text(item[field]))return {field,code:'required',row};
      for(const field of ['storeId','skuId','caseId'] as const)if(item[field]!==scope[field])return {field,code:'scope',row};
      const date=item.observedDate;
      if(typeof date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||
          iso(Date.parse(date))!==date||![scope.baselineWindow,scope.anomalyWindow].some(w=>date>=w.start&&date<=w.end)){
        return {field:'observedDate',code:'day',row};
      }
      if(typeof item.metric!=='string'||!Object.hasOwn(METRIC_UNITS,item.metric))return {field:'metric',code:'metric',row};
      if(item.unit!==METRIC_UNITS[item.metric])return {field:'unit',code:'unit',row};
      if(item.status==='ok'){
        if(item.value===null||!Number.isFinite(item.value)||item.value<0)return {field:'value',code:'number',row};
        if(item.metric==='promotion_active'&&![0,1].includes(item.value))return {field:'value',code:'flag',row};
        if(item.metric!=='price'&&!Number.isSafeInteger(item.value))return {field:'value',code:'count',row};
      }else if(item.status==='missing'||item.status==='error'){
        if(item.value!==null)return {field:'value',code:'empty_value',row};
        if(item.status==='error'&&!text(item.error))return {field:'error',code:'error',row};
      }else return {field:'status',code:'status',row};
      return {field:'sourceUpdatedAt',code:'time',row};
    }
    const key=JSON.stringify([item.metric,item.observedDate,item.source]);
    if(ids.has(item.observationId))return {field:'observationId',code:'duplicate_id',row,related:ids.get(item.observationId)};
    if(logical.has(key))return {field:'source',code:'duplicate_day',row,related:logical.get(key)};
    ids.set(item.observationId,row);
    logical.set(key,row);
  }
  return {field:'dataset',code:'structure'};
}
export function acceptBusinessInput(raw:unknown):BusinessDataset{
  let data:BusinessDataset;
  try{data=validateBusinessDataset(raw)}catch{throw new IntakeError(locate(raw))}
  const sums=new Map<Metric,number>();
  for(const [i,r] of data.observations.entries()){
    const amount=r.value??0;
    const total=sums.get(r.metric)??0;
    if(amount>Number.MAX_SAFE_INTEGER-total)throw new IntakeError({field:'value',code:'range',row:i+1});
    sums.set(r.metric,total+amount);
  }
  return data;
}

type Reason='absent'|'error'|'stale'|'missing'|'conflict';
type Segment={metric:Metric;window:'anomaly'|'baseline';reason:Reason;start:string;end:string;days:number};
const MAX_SEGMENTS=60;
const unavailable=new Set<Reason>(['error','stale','missing','conflict']);
const priority=(s:Segment)=>Number(s.metric!=='units_sold')*4+Number(s.reason!=='conflict')*2+Number(s.window==='baseline');

/** Use only observed dates and their adjacent gaps, including when most or all days are absent. */
function period(rows:Observation[],metric:Metric,window:Segment['window'],bounds:DateWindow,
    states:Map<string,string>,segments:Segment[]){
  const inWindow=rows.filter(row=>row.observedDate>=bounds.start&&row.observedDate<=bounds.end);
  const totalDays=count(bounds);
  const add=(reason:Reason,start:number,end:number)=>{
    if(start>end)return;
    const days=Math.round((end-start)/day)+1;
    const last=segments.at(-1);
    if(last&&last.metric===metric&&last.window===window&&last.reason===reason&&
        Date.parse(last.end)+day===start){
      last.days+=days;
      last.end=iso(end);
    }else segments.push({metric,window,reason,start:iso(start),end:iso(end),days});
  };
  let cursor=Date.parse(bounds.start),usableDays=0,conflictDays=0,invalidDays=0;
  const dates=[...new Set(inWindow.map(row=>row.observedDate))].sort();
  for(const date of dates){
    const t=Date.parse(date);
    add('absent',cursor,t-day);
    const state=states.get(date) as Reason;
    if(unavailable.has(state)){
      add(state,t,t);
      if(state==='conflict')conflictDays++;
      else invalidDays++;
    }else usableDays++;
    cursor=t+day;
  }
  add('absent',cursor,Date.parse(bounds.end));
  const validDays=usableDays+conflictDays;
  return {valid:inWindow.filter(r=>r.status==='ok'&&!predatesObservedDay(r)).length,
    stale:inWindow.filter(predatesObservedDay).length,missing:inWindow.filter(row=>row.status==='missing').length,
    error:inWindow.filter(row=>row.status==='error').length,validDays,totalDays,coverageRatio:validDays/totalDays,
    usableDays,usableRatio:usableDays/totalDays,conflictDays,invalidDays,absentDays:totalDays-dates.length};
}

export function buildDatasetValidationSummary(data:BusinessDataset){
  const {diagnosisCase:scope,observations}=data;
  const {series}=dailyProjection(observations);
  const segments:Segment[]=[];
  const conflicts:Array<{metric:Metric;date:string;sourceCount:number}>=[];
  const summaries=metrics.map(metric=>{
    const rows=observations.filter(row=>row.metric===metric);
    const states=new Map(series.map(row=>[String(row.date),(row.metricStates as Record<Metric,string>)[metric]!]));
    const counts=new Map<string,number>();
    for(const row of rows){
      if(row.status==='ok'&&!predatesObservedDay(row)&&states.get(row.observedDate)==='conflict')
        counts.set(row.observedDate,1+(counts.get(row.observedDate)??0));
    }
    for(const [date,sourceCount] of counts)conflicts.push({metric,date,sourceCount});
    const baseline=period(rows,metric,'baseline',scope.baselineWindow,states,segments);
    const anomaly=period(rows,metric,'anomaly',scope.anomalyWindow,states,segments);
    return {metric,valid:baseline.valid+anomaly.valid,stale:baseline.stale+anomaly.stale,
      missing:baseline.missing+anomaly.missing,error:baseline.error+anomaly.error,baseline,anomaly};
  });
  segments.sort((a,b)=>priority(a)-priority(b)||a.start.localeCompare(b.start)||a.metric.localeCompare(b.metric));
  conflicts.sort((a,b)=>a.date.localeCompare(b.date)||a.metric.localeCompare(b.metric));
  const byMetric=Object.fromEntries(summaries.map(m=>[m.metric,m.baseline.conflictDays+m.anomaly.conflictDays])) as Record<Metric,number>;
  const visible=(window:DateWindow)=>({start:window.start,end:window.end});
  return {valid:true,scope:{storeId:scope.storeId,skuId:scope.skuId,
      baselineWindow:visible(scope.baselineWindow),anomalyWindow:visible(scope.anomalyWindow)},
    observationCount:observations.length,metrics:summaries,readiness:importReadiness(summaries,byMetric),
    conflicts:{count:conflicts.length,byMetric,examples:conflicts.slice(0,20),truncated:conflicts.length>20},
    repairs:{totalSegments:segments.length,truncated:segments.length>MAX_SEGMENTS,segments:segments.slice(0,MAX_SEGMENTS)}};
}
