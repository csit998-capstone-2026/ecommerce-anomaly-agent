import type { DiagnosisCase, FunnelTiming, Metric, Observation } from '../domain/contracts.ts';
import {comparePercent,divide,printed,quantity,type Quantity} from './count-ratios.ts';
import {equalDayPrice,priceRise} from './price-threshold.ts';
import { predatesObservedDay } from './daily-observations.ts';

const DAY=86_400_000;
type Values=Partial<Record<Metric,number>>;
type Day={date:string;time:number;values:Values;ids:string[]};
type Ref={n:number;visitors:bigint;units:bigint;orders:bigint};
type Ratios={visitors:Quantity;units:Quantity;conversion:Quantity};
interface Finding {timing:FunnelTiming;ids:string[]}

const weekday=(x:Day)=>new Date(x.time).getUTCDay();
const span=(date:string,end:string)=>1+(Date.parse(end)-Date.parse(date))/DAY;
const next=(a:Day,b?:Day)=>!!b&&b.time-a.time===DAY;
const one=quantity(1);
const fell=(relative:Quantity)=>comparePercent(relative,one,85)<=0;

// A date contributes at most one value per metric. Reject conflicting values rather than averaging them.
function calendar(scope:DiagnosisCase,rows:Observation[],full:boolean){
  const byDate=new Map<string,Day>();
  for(const row of rows){
    if(!full&&row.metric!=='visitors'&&row.metric!=='units_sold')continue;
    if(row.status!=='ok'||row.value===null||predatesObservedDay(row))continue;
    const date=row.observedDate;
    let day=byDate.get(date);
    if(!day){
      day={date,time:Date.parse(date),values:{},ids:[]};
      byDate.set(date,day);
    }
    const value=day.values[row.metric];
    if(value!==undefined&&value!==row.value)return;
    day.values[row.metric]=row.value;
    day.ids.push(row.observationId);
  }
  const all=[...byDate.values()].sort((a,b)=>a.time-b.time);
  const baseline=all.filter(x=>x.date<=scope.baselineWindow.end);
  const current=all.filter(x=>x.date>=scope.anomalyWindow.start);
  const count=span(scope.baselineWindow.start,scope.baselineWindow.end);
  const refs:Ref[]=Array.from({length:7},()=>({n:0,visitors:0n,units:0n,orders:0n}));
  for(const day of baseline){
    const v=day.values;
    if(!v.visitors||v.units_sold===undefined||full&&(v.paid_orders===undefined||v.stock_on_hand===0))continue;
    const ref=refs[weekday(day)]!;
    ref.n++;
    ref.visitors+=BigInt(v.visitors);
    ref.units+=BigInt(v.units_sold);
    ref.orders+=BigInt(v.paid_orders??0);
  }
  const usable=count>=7&&refs.every(x=>x.n>0)&&refs.reduce((n,x)=>n+x.n,0)>=count/2;
  function ratios(day:Day):Ratios|undefined{
    const v=day.values;
    const ref=refs[weekday(day)]!;
    if(!usable||!v.visitors||v.visitors<10||v.units_sold===undefined||!v.units_sold||
      ref.visitors<30*ref.n||ref.units<5*ref.n)return;
    if(full&&(!v.paid_orders||!v.stock_on_hand||ref.orders<5*ref.n))return;
    const n=BigInt(ref.n);
    return {visitors:quantity(BigInt(v.visitors)*n,ref.visitors),units:quantity(BigInt(v.units_sold)*n,ref.units),
      conversion:full?quantity(BigInt(v.paid_orders!)*ref.visitors,BigInt(v.visitors)*ref.orders):one};
  }
  return {baseline,current,ratios,count};
}

/** A lower-cost query signal from units and visits only. It never asserts a cause. */
export function screenFunnel(scope:DiagnosisCase,rows:Observation[]){
  const cal=calendar(scope,rows,false);
  const zeroDates:string[]=[];
  let unexplained=false,previous:Day|undefined;
  for(const x of cal?.current??[]){
    if(x.values.units_sold===0&&(x.values.visitors??0)>0)zeroDates.push(x.date);
    const m=cal!.ratios(x);
    // Per-visitor units are a product of conversion and basket size.
    if(m&&fell(m.visitors)&&fell(divide(m.units,m.visitors))){
      if(previous&&next(previous,x))unexplained=true;
      previous=x;
    }
  }
  return {zeroWithTraffic:zeroDates.length>0,zeroDates,unexplained};
}

function baseValue(days:Day[],count:number,metric:Metric){
  const v=days.map(x=>x.values[metric]).filter((n):n is number=>n!==undefined);
  if(!v.length||v.length<count/2)return;
  return v.reduce((a,b)=>a+b,0)/v.length;
}

export function inspectFunnel(scope:DiagnosisCase,rows:Observation[]):Finding|undefined{
  const cal=calendar(scope,rows,true);
  if(!cal)return;
  const {current,baseline,ratios,count}=cal;
  if(!current.length||current[0]!.date!==scope.anomalyWindow.start)return;
  const values=current.map(ratios);
  function first(key:keyof Ratios){
    return values.findIndex((r,i)=>r&&fell(r[key])&&next(current[i]!,current[i+1])&&
      values[i+1]&&fell(values[i+1]![key]));
  }
  const start=first('units');
  if(start<0||first('conversion')!==start)return;
  function prefix(until:number){
    return current.slice(0,until+1).every((x,i)=>!!values[i]&&(!i||next(current[i-1]!,x)));
  }
  function make(end:number,outcome:FunnelTiming['outcome'],eventDay?:string):Finding{
    const window=values.slice(start,end+1);
    const average=(key:keyof Ratios)=>Number((window.reduce((n,r)=>n+printed(r![key]),0)/window.length).toFixed(6));
    const timing:FunnelTiming={outcome,start:current[start]!.date,end:current[end]!.date,
      ...(eventDay?{eventDay}:{}),unitRatio:average('units'),trafficRatio:average('visitors'),
      conversionRatio:average('conversion')};
    // Include the baseline and the preceding dates needed to reproduce the first sustained fall.
    const days=baseline.concat(current.slice(0,end+(eventDay?2:1)));
    return {timing,ids:days.flatMap(x=>x.ids).sort()};
  }
  if(!prefix(start+1))return;
  if(first('visitors')===start){
    let end=start+1;
    while(next(current[end]!,current[end+1])&&values[end+1]&&
        Object.values(values[end+1]!).every(fell))end++;
    return make(end,'joint');
  }

  const quotes=baseline.flatMap(d=>d.values.price===undefined?[]:[[d.values.price]]);
  if(quotes.length<count/2)return;
  const price=equalDayPrice(quotes);
  const promo=baseValue(baseline,count,'promotion_active');
  if(!price?.amount||promo===undefined)return;
  for(let i=0;i<current.length;i++){
    const {values:v,date}=current[i]!;
    if(i&&!next(current[i-1]!,current[i]))return;
    if(v.price===undefined||v.promotion_active===undefined||!v.stock_on_hand)return;
    if(priceRise(price,equalDayPrice([[v.price]]))||promo>=.5&&v.promotion_active===0){
      if(i<start+2||!prefix(i-1))return;
      return make(i-1,'before_offer',date);
    }
    if(i>=start&&(!values[i]||!fell(values[i]!.units)||!fell(values[i]!.conversion)))return;
  }
}
