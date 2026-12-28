import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import type {BusinessDataset} from '../../src/data/json-tools.ts';
import {METRIC_UNITS,type Metric} from '../../src/domain/contracts.ts';
import {casesFor} from '../market/generate.ts';
import {twin} from '../revision-pairs/cases.ts';

export const arms=['block','intermittent','paid'] as const;
const faults=['absent','missing','error','stale'] as const;
export type Sample={arm:'known'|typeof arms[number];fault:typeof faults[number];index:number;
  tier:number;dates:string[];input:BusinessDataset;complete:BusinessDataset};
const id=(s:string)=>hash('sha256',s).slice(0,24);
export const design={seed:19790511,products:192,known:96,bootstrap:19790512,resamples:5000};
export function random(key:string){
  let x=parseInt(id(key).slice(0,8),16)||1;
  return ()=>{
    x^=x<<13;x^=x>>>17;x^=x<<5;
    return (x>>>0)/4294967296;
  };
}
export function knownDayCase(index:number):Sample{
  const group=casesFor('confirmation',index),input=group.find(q=>q.truth.scenario==='supplyHidden')!.input;
  const target=twin(group,input)!.rows;
  const dates=target.map(o=>o.observedDate).sort();
  assert.ok(dates.length===6&&target.every(o=>o.metric==='stock_on_hand'&&o.value===0));
  // Keep the hidden case's IDs. Only the six previously validated values return.
  const complete=structuredClone(input);
  for(const row of complete.observations)if(row.metric==='stock_on_hand'&&dates.includes(row.observedDate)){
    Object.assign(row,{status:'ok',value:0,sourceUpdatedAt:row.observedDate+'T22:00:00Z'});
  }
  return {arm:'known',index,tier:index%3,input,complete,dates,fault:'missing'};
}
const metrics=Object.keys(METRIC_UNITS) as Metric[];
const day=86400000;
function hide(complete:BusinessDataset,dates:string[],fault:Sample['fault']){
  const input=structuredClone(complete);
  input.observations=input.observations.filter(row=>{
    if(row.metric!=='stock_on_hand'||!dates.includes(row.observedDate))return true;
    if(fault==='absent')return false;
    if(fault==='stale'){
      row.value=37;row.sourceUpdatedAt=new Date(Date.parse(row.observedDate)-day).toISOString();
    }else{
      row.value=null;row.status=fault;row.sourceUpdatedAt=null;
      if(fault==='error')row.error='Export unavailable';
    }
    return true;
  });
  return input;
}
export function maskedProducts(index:number):Sample[]{
  assert.ok(Number.isSafeInteger(index)&&index>=0&&index<design.products);
  const tier=index%3,key=design.seed+'/'+index,fault=faults[index%4]!;
  const u=random(key),int=(a:number,b:number)=>a+Math.floor(u()*(b-a+1));
  const base=Date.UTC(2021,0,1)+int(0,1460)*day;
  const date=(i:number)=>new Date(base+i*day).toISOString().slice(0,10);
  const first=14+int(0,5),dates=[0,1,3,4,6,8].map(n=>date(first+n));
  const start=first+int(0,2),length=int(4,6),parity=int(0,1);
  const outage=first+int(0,5),duration=int(1,4);
  const daily=int(30,85)*[1,5,21][tier]!,conversion=int(40,135)/1000;
  const price=int(14,510),retain=int(25,58)/100;
  const days=Array.from({length:28},(_,n)=>{
    const weekend=(new Date(base+n*day).getUTCDay()+6)%7>=5;
    const visitors=Math.max(1,Math.round(daily*(weekend?1.34:.87)*int(74,126)/100));
    const rate=conversion*int(80,120)/100;
    const standard={units_sold:0,paid_orders:0},limited={...standard};
    for(let i=0;i<visitors;i++)if(u()<rate){
      const amount=1+Number(u()<.24)+Number(u()<.1);
      standard.units_sold+=amount;standard.paid_orders++;
      if(u()<retain){limited.units_sold+=amount;limited.paid_orders++}
    }
    return {visitors,standard,limited,stock:int(75,1450)};
  });
  const scope={schemaVersion:1 as const,storeId:id('shop/'+key),skuId:id('sku/'+key)};
  return arms.map(arm=>{
    const target={...scope,caseId:id('case/'+key+'/'+arm)};
    const complete:BusinessDataset={synthetic:true,provenance:'stock-review-v1',
      diagnosisCase:{...target,baselineWindow:{start:date(0),end:date(13)},anomalyWindow:{start:date(14),end:date(27)}},
      observations:[]};
    for(const [i,x] of days.entries()){
      const span=i>=first&&i<first+9,observedDate=date(i);
      const zero=arm==='block'?i>=start&&i<start+length:
        arm==='intermittent'&&span&&(i-first)%2===parity;
      const failed=arm==='paid'&&i>=outage&&i<outage+duration;
      const counts=zero||failed?{units_sold:0,paid_orders:0}:span&&arm==='paid'?x.limited:x.standard;
      const values={...counts,stock_on_hand:zero?0:x.stock,visitors:x.visitors,price,promotion_active:1};
      for(const metric of metrics){
        complete.observations.push({...target,observationId:target.caseId+'-'+complete.observations.length,
          observedDate,metric,unit:METRIC_UNITS[metric],source:'shop-'+metric,value:values[metric],status:'ok',
          sourceUpdatedAt:observedDate+'T21:30:00Z',fetchedAt:observedDate+'T23:00:00Z'});
      }
    }
    return {arm,index,tier,fault,input:hide(complete,dates,fault),complete,dates:[...dates]};
  });
}
