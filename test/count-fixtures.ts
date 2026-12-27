import {METRIC_UNITS,type Metric,type Observation} from '../src/domain/contracts.ts';
type Day=[units:number,visitors:number,orders:number,stock?:number|null];
export const dateOf=(i:number)=>new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10);
export function countDataset(n:number,prior:(i:number)=>Day,after:Day[]){
  const ids={schemaVersion:1 as const,caseId:'counts',storeId:'demo',skuId:'one'};
  const diagnosisCase={...ids,baselineWindow:{start:dateOf(0),end:dateOf(n-1)},
    anomalyWindow:{start:dateOf(n),end:dateOf(n+after.length-1)}};
  const observations:Observation[]=[];
  for(let i=0;i<n+after.length;i++){
    const [units_sold,visitors,paid_orders,stock_on_hand=120]=i<n?prior(i):after[i-n]!;
    const at=dateOf(i)+'T23:59:00Z';
    const values={units_sold,visitors,paid_orders,stock_on_hand,price:50,promotion_active:0};
    for(const [name,value] of Object.entries(values)){
      const metric=name as Metric;
      if(value===null)continue;
      observations.push({...ids,observationId:metric+i,metric,unit:METRIC_UNITS[metric],source:'counter',
        status:'ok',value,observedDate:dateOf(i),sourceUpdatedAt:at,fetchedAt:at});
    }
  }
  return {diagnosisCase,observations,synthetic:true};
}
export function borderline(){
  return countDataset(17,i=>[i===3?76:74,120,40],[[63,40,15],[32,40,15],[32,40,15],[32,40,15]]);
}
