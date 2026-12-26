import type { DiagnosisCase,Observation,Verification,DateWindow } from '../domain/contracts.ts';
import { predatesObservedDay } from './daily-observations.ts';

export const DEFAULT_MIN_SALES_DECLINE_RATIO=.1;
export interface SalesSummary {
  baselineDays:number;
  anomalyDays:number;
  baselineDailyAverage:number|null;
  anomalyDailyAverage:number|null;
  changeRatio:number|null;
  gap:NonNullable<Verification['salesGap']>|'zero_baseline'|null;
}
type Decision={summary:SalesSummary;triggered:boolean|null};
type Row={date:string;value:bigint;window:'baseline'|'anomaly'};
type Calendar={rows:Row[];B:bigint;A:bigint;b:number;a:number;minB:number;minA:number;gap:SalesSummary['gap']};
type Influence={date:string;window:Row['window'];changeRatio:number};
export interface SalesSensitivity{
  level:'stable'|'sensitive'|'limited';
  triggered:boolean;
  threshold:number;
  checked:number;
  unavailable:number;
  flipCount:number;
  minRatio:number|null;
  maxRatio:number|null;
  examples:Influence[];
  changeNeeded:number|null;
}
const minimum=(p:DateWindow)=>Math.ceil((Math.round((Date.parse(p.end)-Date.parse(p.start))/86400000)+1)/2);
const fraction=(threshold:number)=>{
  if(!Number.isFinite(threshold)||threshold<0||threshold>1)throw RangeError('Invalid decline ratio');
  const [mantissa,power='0']=String(threshold).split('e');
  const [whole,decimal='']=mantissa!.split('.');
  const scale=10n**BigInt(decimal.length-Number(power));
  return {keep:scale-BigInt(whole+decimal),scale};
};

/** Largest observed total in period two meeting a strictly negative change and the inclusive threshold. */
function cutoff(B:bigint,b:number,a:number,t:ReturnType<typeof fraction>){
  const numerator=B*BigInt(a);
  // A zero threshold must still exclude a flat result.
  return t.keep===t.scale?(numerator-1n)/BigInt(b):numerator*t.keep/(BigInt(b)*t.scale);
}
export function itemBoundary(B:bigint,b:number,a:number,threshold:number){
  if(B<=0n||![b,a].every(n=>Number.isSafeInteger(n)&&n>0))throw RangeError('Invalid period totals');
  return cutoff(B,b,a,fraction(threshold));
}
function ratio(B:bigint,b:number,A:bigint,a:number){
  const base=B*BigInt(a);
  return Number(A*BigInt(b)-base)/Number(base);
}

function calendar(scope:DiagnosisCase,observations:Observation[]):Calendar{
  const minB=minimum(scope.baselineWindow),minA=minimum(scope.anomalyWindow);
  const prior=new Set<string>(),recent=new Set<string>(),days=new Map<string,bigint>();
  let conflict=false;
  for(const r of observations){
    if(r.metric!=='units_sold'||r.status!=='ok'||r.value===null)continue;
    const date=r.observedDate;
    const inBase=date>=scope.baselineWindow.start&&date<=scope.baselineWindow.end;
    if(!inBase&&(date<scope.anomalyWindow.start||date>scope.anomalyWindow.end))continue;
    (inBase?prior:recent).add(date);
    if(predatesObservedDay(r))continue;
    if(!Number.isSafeInteger(r.value)||r.value<0)throw RangeError('Invalid item count');
    const value=BigInt(r.value);
    if(days.has(date)&&days.get(date)!==value)conflict=true;
    else days.set(date,value);
  }
  let B=0n,A=0n,b=0,a=0;
  const rows:Row[]=[];
  for(const [date,value] of days){
    const baseline=date<=scope.baselineWindow.end;
    if(baseline){B+=value;b++}else{A+=value;a++}
    rows.push({date,value,window:baseline?'baseline':'anomaly'});
  }
  const gap=prior.size<minB||recent.size<minA?'missing_units':
    b<minB||a<minA?'stale':conflict?'conflict':B===0n?'zero_baseline':null;
  return {B,b,A,a,rows,minB,minA,gap};
}

export function evaluateSales(scope:DiagnosisCase,observations:Observation[],
    threshold=DEFAULT_MIN_SALES_DECLINE_RATIO):Decision{
  const {B,b,A,a,gap}=calendar(scope,observations);
  const days={baselineDays:b,anomalyDays:a};
  if(gap)return {summary:{...days,gap,baselineDailyAverage:null,anomalyDailyAverage:null,changeRatio:null},
    triggered:null};
  return {summary:{...days,gap:null,baselineDailyAverage:Number(B)/b,anomalyDailyAverage:Number(A)/a,
    changeRatio:ratio(B,b,A,a)},triggered:A<=itemBoundary(B,b,a,threshold)};
}

/** O(records + usable days). Keep three largest flips only, without issuing any additional reads. */
export function salesSensitivity(scope:DiagnosisCase,observations:Observation[],
    threshold=DEFAULT_MIN_SALES_DECLINE_RATIO):SalesSensitivity|null{
  const {B,b,A,a,gap,rows,minB,minA}=calendar(scope,observations);
  if(gap)return null;
  const t=fraction(threshold),limit=cutoff(B,b,a,t),triggered=A<=limit,initial=ratio(B,b,A,a);
  const delta=Number(limit-A+(triggered?1n:0n));
  const out:SalesSensitivity={level:'stable',triggered,threshold,checked:0,unavailable:0,
    flipCount:0,minRatio:null,maxRatio:null,examples:[],changeNeeded:Number.isSafeInteger(delta)?delta:null};
  for(const {date,value,window} of rows){
    const baseline=window==='baseline';
    const bp=baseline?b-1:b,ap=baseline?a:a-1;
    const Bp=baseline?B-value:B,Ap=baseline?A:A-value;
    if(bp<minB||ap<minA||Bp===0n){out.unavailable++;continue}
    const changeRatio=ratio(Bp,bp,Ap,ap);
    out.checked++;
    out.minRatio=Math.min(out.minRatio??Infinity,changeRatio);
    out.maxRatio=Math.max(out.maxRatio??-Infinity,changeRatio);
    if((Ap<=cutoff(Bp,bp,ap,t))===triggered)continue;
    out.flipCount++;
    out.examples.push({date,window,changeRatio});
    out.examples.sort((x,y)=>Math.abs(y.changeRatio-initial)-Math.abs(x.changeRatio-initial)||x.date.localeCompare(y.date));
    if(out.examples.length>3)out.examples.pop();
  }
  out.level=out.flipCount?'sensitive':out.unavailable?'limited':'stable';
  return out;
}
