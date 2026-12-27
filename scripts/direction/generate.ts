import {hash} from 'node:crypto';
import {METRIC_UNITS,type Cause,type Metric} from '../../src/domain/contracts.ts';
import type {BusinessDataset} from '../../src/data/json-tools.ts';

export const config={development:{seed:708321,products:36},confirmation:{seed:913407,products:180}} as const;
export type Split=keyof typeof config;
export type Choice='normal'|'defer'|Cause;
export const scenarioNames=['quiet','visits','payment','joint','lighterPayment','visitsFirst','paymentFirst',
  'late2','late4','late6','outage','return','higherPrice','offerEnd','smallerBasket','hiddenOrders','hiddenStock','spike'] as const;
export type Scenario=typeof scenarioNames[number];
type State={before:number;after:number;unverified:boolean;impacts:number[]};
export type Answer=State&{product:number;stratum:number;scenario:Scenario;onset:number;ordinary:number;primary:Choice;loose:Choice};
export type Costs=Record<Metric,number>;
export type Example={input:BusinessDataset;costs:Costs;answer:Answer};
const drivers:Choice[]=['traffic_decline','conversion_decline','stockout','price_or_promotion_change','defer'];
export function reference(s:State,loose=false):Choice{
  if(!s.before)return 'defer';
  if(10*s.after>9*s.before)return 'normal';
  if(s.unverified)return 'defer';
  const loss=s.before-s.after;
  const [first,second]=s.impacts.toSorted((a,b)=>b-a);
  if(!first||2*first<loss||(loose?second!>=first:5*second!>=loss))return 'defer';
  return drivers[s.impacts.indexOf(first)]!;
}
function random(seed:number){
  let state=seed>>>0;
  return ()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return (state+.5)/4294967296};
}
const code=(s:string)=>hash('sha256',s).slice(0,18);
const metrics:Metric[]=['units_sold','visitors','paid_orders','stock_on_hand','price','promotion_active'];
const week=[91,102,95,108,123,135,74];
const tiers=[[35,70],[160,360],[850,1450]] as const;

function population(seed:number,stratum:number){
  const sample=random(seed),pick=(l:number,h:number)=>l+Math.floor((h+1-l)*sample());
  const size=tiers[Math.floor(stratum/4)]!,scale=pick(size[0],size[1]);
  const rate=pick(5,14)/100,regularBasket=pick(28,58)/100,offset=pick(0,6);
  const visitKeep=pick(40,68)/100,payKeep=pick(40,68)/100,mild=pick(75,89)/100;
  const onset=pick(0,3),price=pick(40,560),spikeDay=pick(0,13);
  const start=Date.parse('2025-07-07')+offset*86400000;
  const day=(i:number)=>new Date(start+i*86400000).toISOString().slice(0,10);
  const costs:Costs={units_sold:1,visitors:1,paid_orders:pick(1,7),stock_on_hand:pick(1,7),price:pick(2,9),promotion_active:pick(1,8)};
  const days=Array.from({length:28},(_,i)=>{
    const shift=i>=14&&stratum%4>=2?2:0;
    const weekly=week[(i+offset+shift)%7]!/100;
    const pool=Math.max(1,Math.round(2*scale*weekly*(.8+.4*sample())));
    const appetite=.78+.44*sample();
    const basket=regularBasket*(stratum%2?appetite:1);
    const seats=Array.from({length:6},()=>({u:0,o:0,v:0}));
    for(let n=0;n<pool;n++){
      if(sample()>=.5)continue;
      const keep=sample()<visitKeep,paid=sample()<rate*appetite,pay=sample();
      const units=1+Number(sample()<basket)+Number(sample()<.18);
      // Compute all potential purchases once for this visitor, including
      // their actual basket size in the absence of a payment interruption.
      for(let j=0;j<6;j++){
        if((j&1)&&!keep)continue;
        const dest=seats[j]!;
        dest.v++;
        if(!paid||j>=2&&pay>=(j>=4?mild:payKeep))continue;
        dest.o++;dest.u+=units;
      }
    }
    return {seats,stock:pick(200,2600)};
  });
  return {days,day,costs,price,spikeDay,onset};
}
function change(name:Scenario,n:number,start:number){
  const on=n>=start,lag=n>=start+5;
  const traffic=on&&['visits','joint','lighterPayment','visitsFirst','late2','late4','late6',
    'return','smallerBasket','hiddenOrders','hiddenStock'].includes(name)||lag&&name==='paymentFirst';
  const payment=on&&['payment','joint','lighterPayment','paymentFirst','hiddenOrders'].includes(name)||lag&&name==='visitsFirst';
  const offer=on&&(name==='higherPrice'||name==='offerEnd');
  const outage=(name==='late2'&&n>=12||['late4','hiddenStock'].includes(name)&&n>=10||name==='late6'&&n>=8||
    (name==='outage'||name==='return')&&n>=4&&n<9);
  return {traffic,payment,offer,outage,basket:on&&name==='smallerBasket'};
}
export function examples(split:Split,product:number):Example[]{
  const cfg=config[split];
  if(!cfg||!Number.isInteger(product)||product<0||product>=cfg.products)throw Error('Unknown product group');
  const id=cfg.seed+'/'+product,stratum=product%12;
  const seed=Number.parseInt(code('visits/'+id).slice(0,8),16);
  const {days,day,costs,price,spikeDay,onset}=population(seed,stratum);
  const base=days.slice(0,14).reduce((n,d)=>n+d.seats[0]!.u,0);
  const spike=Math.ceil(base*.35)+1;
  return scenarioNames.map((name,k)=>{
    const keys={schemaVersion:1 as const,caseId:'sample-'+code('example/'+id+'/'+k),
      storeId:'shop-'+code('store/'+id),skuId:'goods-'+code('item/'+id)};
    const input:BusinessDataset={synthetic:true,provenance:'local-simulation',diagnosisCase:{...keys,
      baselineWindow:{start:day(0),end:day(13)},anomalyWindow:{start:day(14),end:day(27)}},observations:[]};
    const impacts=[0,0,0,0,0];
    let before=0,after=0,ordinary=0;
    for(const [i,d] of days.entries()){
      const n=i-14,flags=change(name,n,onset);
      const potential=(undo=-1)=>{
        const lost=flags.traffic&&undo!==0;
        const cut=(flags.payment&&undo!==1||flags.offer&&undo!==3)?(name==='lighterPayment'?4:2):0;
        const {o,u,v}=d.seats[cut+Number(lost)]!;
        if(flags.outage&&undo!==2)return {u:0,o:0,v};
        if(name==='spike'&&i===spikeDay)return {u:u+spike,o:o+1,v:v+1};
        return {u:flags.basket&&undo!==4?o:u,o,v};
      };
      const {u,o,v}=potential();
      if(n<0)before+=u;
      else{
        after+=u;ordinary+=d.seats[0]!.u;
        for(let j=0;j<5;j++)impacts[j]!+=potential(j).u-u;
      }
      const state:Record<Metric,number|null>={units_sold:u,visitors:v,
        paid_orders:name==='hiddenOrders'&&n>=onset?null:o,
        stock_on_hand:flags.outage?(name==='hiddenStock'?null:0):d.stock,
        price:flags.offer&&name==='higherPrice'?Math.round(price*1.24):price,
        promotion_active:flags.offer&&name==='offerEnd'?0:1};
      const date=day(i);
      for(const metric of metrics){
        const value=state[metric];
        input.observations.push({...keys,observationId:keys.caseId+'-'+input.observations.length,observedDate:date,
          metric,source:'daily-'+metric,status:value===null?'missing':'ok',value,unit:METRIC_UNITS[metric],
          sourceUpdatedAt:value===null?null:date+'T22:00:00Z',fetchedAt:date+'T23:00:00Z'});
      }
    }
    const state={before,after,impacts,unverified:name==='hiddenOrders'||name==='hiddenStock'};
    return {input,costs:{...costs},answer:{...state,product,stratum,scenario:name,onset,ordinary,
      primary:reference(state),loose:reference(state,true)}};
  });
}
export function* products(split:Split){
  for(let n=0;n<config[split].products;n++)yield examples(split,n);
}
