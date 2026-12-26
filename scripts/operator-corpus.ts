import { createHash, hash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import type { BusinessDataset } from '../src/data/json-tools.ts';
import type { Cause,Metric,Observation } from '../src/domain/contracts.ts';

export const scenarios=['steady','growth','traffic','conversion','shortage','promoEnd','earlyPrice','coincide',
  'latePrice','trafficStock','trafficConversion','basket','missingStock','missingOrders','conflict',
  'missingTraffic','priceGap','zeroBase','conversionStock','weeklyLow'] as const;
type Scenario=typeof scenarios[number];
export type Decision=Cause|'defer'|'normal';
export type Split='development'|'confirmation';
export type Costs=Record<Metric,number>;
const truth:Record<Scenario,Decision>={
  steady:'normal',growth:'normal',traffic:'traffic_decline',conversion:'conversion_decline',
  shortage:'stockout',promoEnd:'price_or_promotion_change',earlyPrice:'price_or_promotion_change',
  coincide:'defer',latePrice:'conversion_decline',trafficStock:'traffic_decline',
  trafficConversion:'traffic_decline',basket:'defer',missingStock:'defer',missingOrders:'defer',
  conflict:'defer',missingTraffic:'defer',priceGap:'defer',zeroBase:'defer',
  conversionStock:'conversion_decline',weeklyLow:'normal',
};
export const splitOptions={development:{seed:781091,n:6},confirmation:{seed:559873,n:48}};
const units={visitors:'visitors',units_sold:'items',stock_on_hand:'items',paid_orders:'orders',
  promotion_active:'flag',price:'CNY'} as const;
const metrics=Object.keys(units) as Metric[];
const token=(s:string)=>hash('sha256',s).slice(0,18);
function generator(seed:number){
  // Park–Miller sequence. All draws are completed once per SKU before applying interventions.
  let v=seed;
  return (lo=0,hi=1)=>{v=v*48271%2147483647;return lo+v/2147483647*(hi-lo)};
}

interface Pair {
  input:BusinessDataset;
  label:{caseId:string;profile:number;scenario:Scenario;primary:Decision;later:Cause|null;onset:string;late:string};
  prices:Costs;
}

export function* challenge(split:Split):Generator<Pair>{
  const {n,seed}=splitOptions[split];
  for(let profile=0;profile<n;profile++){
    const draw=generator(seed+profile*643);
    const int=(lo:number,hi:number)=>Math.floor(draw(lo,hi+1));
    const storeId='shop-'+token('shop'+seed+'-'+profile);
    const skuId='product-'+token('product'+seed+'-'+profile);
    const now=Date.UTC(2023,1,1)+int(0,1150)*86400000;
    const day=(t:number)=>new Date(now+t*86400000).toISOString().slice(0,10);
    const before=int(15,37),after=int(10,19),onset=int(0,2);
    const later=onset+int(3,Math.min(6,after-onset-3));
    const recovery=Math.min(after,later+int(2,6));
    const supply=int(15,300),basePrice=int(31,530),higher=Math.round(basePrice*draw(1.12,1.32)*100)/100;
    const buyers=int(300,2900),checkout=draw(.063,.15),bundle=draw(1.9,4.3);
    const trafficScale=draw(.54,.77),conversionScale=draw(.52,.76),sizeScale=draw(.55,.72);
    const phase=draw(0,2*Math.PI),amplitude=draw(.08,.23);
    const prices:Costs={units_sold:1,visitors:1,stock_on_hand:int(1,5),paid_orders:int(1,6),
      price:int(1,9),promotion_active:int(1,9)};
    const profileDays=Array.from({length:before+after},(_,i)=>{
      const t=i-before,wave=Math.cos((2*Math.PI*t/7)+phase);
      return {t,wave,visits:buyers*(1+wave*amplitude)*draw(.945,1.055),
        rate:checkout*draw(.934,1.066),size:bundle*draw(.952,1.048),stock:supply+int(1,100)};
    });
    const one=token('case-'+seed+'-'+profile);
    for(const s of scenarios){
      const caseId='op-'+token(one+'-'+s);
      const scope={schemaVersion:1 as const,storeId,skuId,caseId};
      const observations:Observation[]=[];
      for(const d of profileDays){
        const {t}=d;
        const active=t>=onset;
        const event=(s==='shortage'||s==='missingStock')?active&&t<onset+Math.ceil(after*.45):
          (s==='trafficStock'||s==='conversionStock')&&t>=later&&t<recovery;
        const traffic=active&&['traffic','trafficStock','trafficConversion','coincide','missingOrders','missingTraffic','conflict'].includes(s);
        const cv=active&&['conversion','promoEnd','earlyPrice','latePrice','priceGap','conversionStock','coincide','missingOrders'].includes(s)
          ||s==='trafficConversion'&&t>=later;
        const visits=d.visits*(s==='weeklyLow'?1+.22*d.wave:1);
        const visitors=Math.round(visits*(traffic?trafficScale:active&&s==='growth'?1.28:1));
        const paid_orders=event||s==='zeroBase'&&t<0?0:Math.round(visitors*d.rate*(cv?conversionScale:1));
        const values:Record<Metric,number>={
          visitors,paid_orders,units_sold:Math.round(paid_orders*d.size*(active&&s==='basket'?sizeScale:1)),
          stock_on_hand:event?0:d.stock,
          price:(s==='earlyPrice'&&active)||(['latePrice','priceGap'].includes(s)&&t>=later)?higher:basePrice,
          promotion_active:s==='promoEnd'&&t<onset?1:0,
        };
        for(const metric of metrics){
          const masked=(s==='missingStock'&&event&&metric==='stock_on_hand')||
            (s==='missingTraffic'&&active&&metric==='visitors')||
            (s==='missingOrders'&&active&&metric==='paid_orders')||(s==='priceGap'&&t===onset&&metric==='price');
          const row:Observation={...scope,observationId:caseId+'-'+observations.length,observedDate:day(t),
            fetchedAt:day(t)+'T23:59:00Z',source:'export-'+metric,sourceUpdatedAt:masked?null:day(t)+'T22:00:00Z',
            status:masked?'missing':'ok',metric,unit:units[metric],value:masked?null:values[metric]};
          observations.push(row);
          if(s==='conflict'&&t===onset&&metric==='units_sold'){
            observations.push({...row,value:row.value!*3,source:'second-export',observationId:caseId+'-'+observations.length});
          }
        }
      }
      yield {
        input:{diagnosisCase:{...scope,baselineWindow:{start:day(-before),end:day(-1)},
          anomalyWindow:{start:day(0),end:day(after-1)}},synthetic:true,provenance:'controlled-operations-study',observations},
        label:{caseId,profile,scenario:s,primary:truth[s],
          later:s==='trafficStock'||s==='conversionStock'?'stockout':null,onset:day(onset),late:day(later)},
        prices:{...prices}
      };
    }
  }
}

export function corpusDigest(split:Split){
  const inputs=createHash('sha256'),labels=createHash('sha256'),costs=createHash('sha256');
  let n=0;
  for(const {input,label,prices} of challenge(split)){
    inputs.update(JSON.stringify(input)+'\n');
    labels.update(JSON.stringify(label)+'\n');
    costs.update(JSON.stringify(prices)+'\n');
    n++;
  }
  return {n,inputs:inputs.digest('hex'),labels:labels.digest('hex'),costs:costs.digest('hex')};
}
export async function verifyCorpus(){
  const target=new URL('../eval/results/operator-corpus.json',import.meta.url);
  const frozen=JSON.parse(await readFile(target,'utf8'));
  for(const split of ['development','confirmation'] as const)assert.deepEqual(corpusDigest(split),frozen[split]);
}
if(import.meta.main){
  if(process.argv[2]==='--freeze'){
    await writeFile(new URL('../eval/results/operator-corpus.json',import.meta.url),JSON.stringify({
      scope:'Internal simulation. Reconstruct with scripts/operator-corpus.ts. Each digest covers ordered newline-delimited JSON.',
      development:corpusDigest('development'),confirmation:corpusDigest('confirmation')
    },null,2)+'\n',{flag:'wx'});
  }else if(process.argv[2]==='--export'){
    const split=process.argv[3];
    assert.ok(split==='development'||split==='confirmation');
    await verifyCorpus();
    for(const {input} of challenge(split))process.stdout.write(JSON.stringify(input)+'\n');
  }else{
    assert.ok(process.argv[2]==='--check'||process.argv[2]===undefined);
    await verifyCorpus();
    console.log('Challenge inputs, labels and costs verified.');
  }
}
