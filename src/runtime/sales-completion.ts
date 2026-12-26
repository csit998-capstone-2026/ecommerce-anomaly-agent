import type {DiagnosisCase,DateWindow,Observation} from '../domain/contracts.ts';
import {predatesObservedDay} from '../algorithms/daily-observations.ts';
import {DEFAULT_MIN_SALES_DECLINE_RATIO,evaluateSales} from '../algorithms/sales-screen.ts';

type Input={diagnosisCase:DiagnosisCase;observations:Observation[]};
type Side='baseline'|'anomaly';
export type Period={units:bigint;days:number;missing:number};
type Option={date:string;reference:bigint};
type SidePlan=Period&{order:Option[]};
type Boundary=
  |{status:'both';side:null;pivot:null;final:null}
  |{status:'open';side:Side;pivot:string;final:null}
  |{status:'certain';side:null;pivot:null;final:boolean};
const day=86400000;
const length=(window:DateWindow)=>1+(Date.parse(window.end)-Date.parse(window.start))/day;

/** Known days contribute their observed counts. Unreported totals can only
 * increase. A proof concerns the all-day 10% decision, never the missing values. */
export function completionBoundary(base:Period,recent:Period):Boundary{
  if(base.missing&&recent.missing)return {status:'both',side:null,pivot:null,final:null};
  const left=10n*BigInt(base.days);
  const right=9n*BigInt(recent.days);
  const slack=right*base.units-left*recent.units;
  if(recent.missing&&slack>=0n){
    return {status:'open',side:'anomaly',pivot:String(slack/left+1n),final:null};
  }
  if(base.missing&&slack<0n){
    return {status:'open',side:'baseline',pivot:String((-slack+right-1n)/right),final:null};
  }
  return {status:'certain',side:null,pivot:null,final:slack>=0n};
}

function group(window:DateWindow,known:Map<string,bigint>){
  const amounts:bigint[]=[],gaps:{date:string;dow:number}[]=[];
  const byDay=Array.from({length:7},()=>[] as bigint[]);
  const days=length(window);
  for(let n=0,start=Date.parse(window.start);n<days;n++){
    const point=new Date(start+n*day);
    const date=point.toISOString().slice(0,10),dow=point.getUTCDay();
    const units=known.get(date);
    if(units===undefined)gaps.push({date,dow});
    else{amounts.push(units);byDay[dow]!.push(units)}
  }
  const median=(list:bigint[])=>list.sort((x,y)=>x===y?0:x<y?-1:1)[Math.floor((list.length-1)/2)];
  return {units:amounts.reduce((x,y)=>x+y,0n),days,gaps,typical:median(amounts),week:byDay.map(median)};
}
type Group=ReturnType<typeof group>;
function candidates(g:Group,other:Group):SidePlan{
  const order=g.gaps.map(({date,dow})=>({date,reference:g.week[dow]??other.week[dow]??g.typical!}));
  order.sort((x,y)=>x.reference===y.reference?x.date.localeCompare(y.date):x.reference>y.reference?-1:1);
  return {days:g.days,units:g.units,missing:order.length,order};
}

/** Read only already available data. The reference values are private to query
 * ordering and never appear as evidence, suggested quantities or stop inputs. */
export function readCalendar(input:Input,threshold=DEFAULT_MIN_SALES_DECLINE_RATIO){
  const c=input.diagnosisCase;
  if(threshold!==.1||length(c.baselineWindow)>366||length(c.anomalyWindow)>366)return null;
  const inPeriod=(date:string,w:DateWindow)=>w.start<=date&&date<=w.end;
  const rows=input.observations.filter(r=>r.metric==='units_sold'&&r.caseId===c.caseId&&
    r.storeId===c.storeId&&r.skuId===c.skuId&&
    (inPeriod(r.observedDate,c.baselineWindow)||inPeriod(r.observedDate,c.anomalyWindow)));
  const {triggered,summary}=evaluateSales(c,rows,threshold);
  if(triggered===null||summary.baselineDays+summary.anomalyDays===length(c.baselineWindow)+length(c.anomalyWindow))return null;
  const known=new Map<string,bigint>();
  for(const row of rows)if(row.status==='ok'&&row.value!==null&&!predatesObservedDay(row)){
    known.set(row.observedDate,BigInt(row.value));
  }
  const b=group(c.baselineWindow,known),a=group(c.anomalyWindow,known);
  return {baseline:candidates(b,a),anomaly:candidates(a,b),rawTriggered:triggered};
}

function plannedCost(first:Side,base:SidePlan,recent:SidePlan){
  // With gaps in both periods no single side is decisive. Complete one,
  // then compare the other side to its exact integer crossing.
  const start=first==='baseline'?base:recent;
  const tail=first==='baseline'?recent:base;
  const estimated={days:start.days,missing:0,units:start.order.reduce((s,o)=>s+o.reference,start.units)};
  const crossing=first==='baseline'?completionBoundary(estimated,tail):completionBoundary(tail,estimated);
  let cost=start.missing;
  if(crossing.pivot!==null){
    let need=BigInt(crossing.pivot);
    for(const item of tail.order){
      cost++;
      need-=item.reference;
      if(need<=0n)break;
    }
  }
  return cost;
}
export function nextSalesDate(base:SidePlan,recent:SidePlan){
  if(!base.missing)return recent.order[0]?.date??null;
  if(!recent.missing)return base.order[0]?.date??null;
  const prior=plannedCost('baseline',base,recent),after=plannedCost('anomaly',base,recent);
  const first=prior<after||(prior===after&&base.missing<recent.missing)?base:recent;
  return first.order[0]!.date;
}
export function planSalesChecks(input:Input,threshold=DEFAULT_MIN_SALES_DECLINE_RATIO){
  const data=readCalendar(input,threshold);
  if(!data)return null;
  const {baseline,anomaly,rawTriggered}=data;
  const boundary=completionBoundary(baseline,anomaly);
  return {rawTriggered,boundary,missing:{baseline:baseline.missing,anomaly:anomaly.missing},
    next:boundary.status==='certain'?null:nextSalesDate(baseline,anomaly)};
}
export type SalesCheckPlan=NonNullable<ReturnType<typeof planSalesChecks>>;
