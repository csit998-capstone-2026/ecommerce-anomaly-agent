import type { DiagnosisCase, Metric, Observation, OrderCheck } from '../domain/contracts.ts';
import { predatesObservedDay } from './daily-observations.ts';

const DAY=86_400_000;
const weekday = (day:string)=>new Date(day+'T00:00:00Z').getUTCDay();
type Values = Partial<Record<Metric,number>>;
type Day = Values & {paid_orders:number; visitors:number; units_sold:number};
const comparable = (v:Values):v is Day =>
  v.visitors!==undefined && v.visitors>0 && v.paid_orders!==undefined && v.units_sold!==undefined;

/**
 * Match actual and baseline weekday composition. We compare aggregate
 * units/order, not the unweighted average of daily units/order ratios.
 * A result is a scope limit on the conversion hypothesis, never a new cause.
 */
export function inspectOrders(scope: DiagnosisCase, observations: Observation[]): OrderCheck | undefined {
  const byDay = new Map<string,Values>();
  for (const row of observations) {
    if (row.status!=='ok' || row.value===null || predatesObservedDay(row)) continue;
    if (!['paid_orders','visitors','units_sold','stock_on_hand'].includes(row.metric)) continue;
    const day = byDay.get(row.observedDate) ?? {};
    if (day[row.metric] !== undefined && day[row.metric] !== row.value) return;
    day[row.metric] = row.value;
    byDay.set(row.observedDate,day);
  }
  const {baselineWindow:base,anomalyWindow:now}=scope;
  const references=Array.from({length:7},()=>({days:0,orders:0,units:0,traffic:0}));
  for(const [key,v] of byDay) {
    if(key<base.start || key>base.end || !comparable(v) || v.stock_on_hand===0) continue;
    const ref=references[weekday(key)];
    ref.days++;
    ref.orders+=v.paid_orders;
    ref.units+=v.units_sold;
    ref.traffic+=v.visitors;
  }
  const windowDays=Math.round((Date.parse(now.end)-Date.parse(now.start))/DAY)+1;
  const minimum=Math.max(2,Math.ceil(windowDays/2));
  let currentUnits=0,currentOrders=0,expectedUnits=0,expectedOrders=0,days=0;
  let stablePrefix=true;
  let beforeGap=false;
  for (let i=0;i<windowDays;i++) {
    const key=new Date(Date.parse(now.start)+DAY*i).toISOString().slice(0,10);
    const v=byDay.get(key);
    const ref=references[weekday(key)];
    if (v && comparable(v) && v.units_sold===0 && v.paid_orders===0 && v.stock_on_hand===undefined) {
      // A later data gap must never be used to prove the earlier decline.
      if (stablePrefix && days>=minimum && days>windowDays/2) beforeGap=true;
      break;
    }
    if(!v || !comparable(v) || !v.stock_on_hand || ref.orders<=0 || ref.units<=0) {
      stablePrefix=false;
      continue;
    }
    const expectedOrderDay=ref.orders/ref.days;
    const expectedUnitDay=ref.units/ref.days;
    stablePrefix &&= v.paid_orders>0 && v.units_sold>0 && v.paid_orders<0.9*expectedOrderDay &&
      v.units_sold<0.9*expectedUnitDay && v.paid_orders/v.visitors<0.9*(ref.orders/ref.traffic);
    days++;
    currentOrders+=v.paid_orders;
    currentUnits+=v.units_sold;
    expectedOrders+=expectedOrderDay;
    expectedUnits+=expectedUnitDay;
  }
  if (days<minimum || currentOrders<=0 || currentUnits<=0) return;
  const expectedUnitsPerOrder=expectedUnits/expectedOrders;
  const currentUnitsPerOrder=currentUnits/currentOrders;
  const details = {days,currentOrders,currentUnits,expectedOrders,expectedUnits,
    expectedUnitsPerOrder,currentUnitsPerOrder};
  if (currentOrders>=expectedOrders*0.9 && currentUnits<expectedUnits*0.9 &&
      currentUnitsPerOrder<expectedUnitsPerOrder*0.9) return {outcome:'basket_change',...details};
  if (beforeGap) return {outcome:'before_gap',...details};
}
