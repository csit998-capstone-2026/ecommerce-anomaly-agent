import {hash,createHash} from 'node:crypto';
import {METRIC_UNITS,type Metric,type Cause,type Observation} from '../../src/domain/contracts.ts';
import type {BusinessDataset} from '../../src/data/json-tools.ts';

// Only domain units and data shapes are shared with the diagnosis program.
export const config={development:{products:18,seed:630127},confirmation:{products:96,seed:918553}};
export type Split=keyof typeof config;
export const scenarios=['natural','visits','payment','supply','higherPrice','offerEnd','basket','joint',
  'latePrice','lateSupply','visitsHidden','supplyHidden','orderSpike'] as const;
export type Scenario=typeof scenarios[number];
export const tiers=['low','medium','high'] as const;
export type Tier=typeof tiers[number];
export type Decision=Cause|'defer'|'normal';
export type Costs=Record<Metric,number>;
const visible:Partial<Record<Scenario,Cause>>={
  visits:'traffic_decline',payment:'conversion_decline',supply:'stockout',higherPrice:'price_or_promotion_change',
  offerEnd:'price_or_promotion_change',latePrice:'conversion_decline',lateSupply:'traffic_decline'
};
type ActionInput={scenario:Scenario;before:number;after:number;noPrimary:number};
export function reference({scenario,before,after,noPrimary}:ActionInput,loose=false):Decision{
  if(!before)return 'defer';
  if(10*after>9*before)return 'normal';
  const removed=noPrimary-after;
  if(removed<1||(!loose&&2*removed<before-after))return 'defer';
  return visible[scenario]??'defer';
}
export type Truth=ActionInput&{primary:Decision;loose:Decision;product:number;tier:Tier;
  undisturbed:number;onset:number;dailyVisitors:number;conversionPct:number};
export type Example={input:BusinessDataset;truth:Truth;costs:Costs};

const token=(text:string)=>hash('sha256',text).slice(0,20);
const total=(a:number,b:number)=>a+b;
const week=[92,94,82,103,119,138,72];
const traffic=[[25,55],[150,300],[1100,1700]] as const;
const metrics=Object.keys(METRIC_UNITS) as Metric[];
const day=86_400_000;
function stream(seed:number){
  // Mulberry32, local random stream per product. Never advance it in the intervention loop.
  let state=seed|0;
  return ()=>{
    state=(state+0x6d2b79f5)|0;
    let z=state;
    z=Math.imul(z^(z>>>15),z|1);
    z^=z+Math.imul(z^(z>>>7),z|61);
    return ((z^(z>>>14))>>>0)/4294967296;
  };
}
type Counts={visitors:number;paid_orders:number;units_sold:number};
const empty=():Counts=>({visitors:0,paid_orders:0,units_sold:0});
function record(counts:Counts,paid:boolean,items:number){
  counts.visitors++;
  if(paid){counts.paid_orders++;counts.units_sold+=items}
}

// One draw gives all potential outcomes, including no intervention at the same time.
export function casesFor(split:Split,product:number):Example[]{
  if(!config[split]||!Number.isInteger(product)||product<0||product>=config[split].products)
    throw Error('Invalid product or partition');
  const {seed}=config[split],id=seed+'/'+product;
  const u=stream(Number.parseInt(token(id).slice(0,8),16));
  const int=(a:number,b:number)=>a+Math.floor((b-a+1)*u());
  const band=product%3,range=traffic[band]!;
  const tier=tiers[band]!,dailyVisitors=int(range[0],range[1]),conversionPct=int(4,12);
  const price=int(27,560),higher=price+Math.ceil(price*int(12,36)/100);
  const phase=int(0,6),onset=int(0,2),billing=int(25,70);
  const keepVisitor=int(42,73),keepOrder=int(40,71),spikeDay=int(0,13);
  const costs:Costs={units_sold:1,visitors:1,paid_orders:int(1,9),stock_on_hand:int(1,9),
    price:int(1,9),promotion_active:int(1,9)};
  const start=Date.UTC(2022,0,1)+int(0,1200)*day;
  const date=(i:number)=>new Date(start+day*i).toISOString().slice(0,10);
  const sequence=Array.from({length:28},(_,i)=>{
    const pool=Math.max(1,Math.round(2*dailyVisitors*week[(i+phase)%7]!*int(77,123)/10000));
    const chance=conversionPct*int(84,116)/10000;
    const regular=empty(),fewer=empty(),lower=empty(),both=empty();
    for(let j=0;j<pool;j++){
      if(u()>=.5)continue;
      const stays=u()*100<keepVisitor,paid=u()<chance,retained=u()*100<keepOrder;
      const amount=1+Number(u()*100<billing)+Number(u()<.15);
      record(regular,paid,amount);
      record(lower,paid&&retained,amount);
      if(stays){
        record(fewer,paid,amount);
        record(both,paid&&retained,amount);
      }
    }
    return {regular,fewer,lower,both,stock:int(300,1600)};
  });
  const undisturbed=sequence.slice(14).map(r=>r.regular.units_sold).reduce(total,0);
  const spike=Math.ceil(sequence.slice(0,14).map(r=>r.regular.units_sold).reduce(total,0)*.32)+1;
  const shared={schemaVersion:1 as const,storeId:'b-'+token('shop/'+id),skuId:'p-'+token('item/'+id)};
  return scenarios.map((scenario,k)=>{
    const scope={...shared,caseId:'s-'+token('entry/'+id+'/'+k)};
    const input:BusinessDataset={synthetic:true,provenance:'controlled-market',
      diagnosisCase:{...scope,baselineWindow:{start:date(0),end:date(13)},anomalyWindow:{start:date(14),end:date(27)}},
      observations:[]};
    const rows:Observation[]=input.observations;
    let before=0,after=0,noPrimary=0;
    for(const [i,row] of sequence.entries()){
      const t=i-14,on=t>=onset;
      const missingVisits=scenario==='visitsHidden'&&on;
      const outage=(scenario==='supply'||scenario==='supplyHidden')&&on&&t<onset+6;
      const later=scenario==='lateSupply'&&t>=10;
      const people=on&&['visits','lateSupply','visitsHidden'].includes(scenario)?row.fewer:
        on&&['payment','higherPrice','offerEnd','latePrice'].includes(scenario)?row.lower:
        on&&scenario==='joint'?row.both:row.regular;
      const actual={...people};
      if(later||outage)actual.paid_orders=actual.units_sold=0;
      if(scenario==='basket'&&on)actual.units_sold=actual.paid_orders;
      if(scenario==='orderSpike'&&i===spikeDay){
        actual.visitors++;actual.paid_orders++;actual.units_sold+=spike;
      }
      if(t<0)before+=actual.units_sold;
      else{
        after+=actual.units_sold;
        noPrimary+=later?0:row.regular.units_sold;
      }
      const data:Record<Metric,number|null>={...actual,
        visitors:missingVisits?null:actual.visitors,
        stock_on_hand:outage&&scenario==='supplyHidden'?null:later||outage?0:row.stock,
        price:on&&scenario==='higherPrice'||scenario==='latePrice'&&t>=onset+5?higher:price,
        promotion_active:scenario==='offerEnd'&&on?0:1};
      const observedDate=date(i);
      for(const metric of metrics){
        const value=data[metric];
        rows.push({...scope,observationId:scope.caseId+'-'+rows.length,metric,observedDate,value,
          source:'day-'+metric,status:value===null?'missing':'ok',unit:METRIC_UNITS[metric],
          sourceUpdatedAt:value===null?null:observedDate+'T22:00:00Z',fetchedAt:observedDate+'T23:00:00Z'});
      }
    }
    const state={scenario,before,after,noPrimary};
    return {input,costs:{...costs},truth:{...state,product,tier,dailyVisitors,conversionPct,onset,undisturbed,
      primary:reference(state),loose:reference(state,true)}};
  });
}

export function fingerprints(split:Split){
  const inputs=createHash('sha256'),answers=createHash('sha256');
  let count=0;
  for(let i=0;i<config[split].products;i++){
    for(const {input,truth,costs} of casesFor(split,i)){
      const id=input.diagnosisCase.caseId;
      inputs.update(JSON.stringify({input,costs})+'\n');
      answers.update(JSON.stringify({id,truth})+'\n');
      count++;
    }
  }
  return {...config[split],count,inputs:inputs.digest('hex'),answers:answers.digest('hex')};
}
