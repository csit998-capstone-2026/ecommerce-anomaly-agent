import type {Evidence,Observation,Verification} from '../domain/contracts.ts';
import {predatesObservedDay} from './daily-observations.ts';

type Gap=NonNullable<Verification['timingGap']>;
type Signal=NonNullable<Gap['metrics']>[number];
const labels={price:'价格',promotion_active:'促销',stock_on_hand:'可售库存'} as const;
const candidates:Record<Gap['cause'],Signal[]>={
  price_or_promotion_change:['price','promotion_active'],stockout:['stock_on_hand'],
};

/** A cause can combine several distinct signals. Only a cited signal missing
 * on the actual onset day blocks its timing. A zero is a valid observation. */
export function missingAtOnset(day:string,cause:Gap['cause'],facts:Evidence[],rows:Observation[]):Signal[] {
  const ids=new Set<string>();
  for(const e of facts){
    if(e.cause===cause&&e.polarity==='supports'&&e.temporalRole==='uncertain'&&e.salesDropDay===day){
      for(const id of e.observationIds)ids.add(id);
    }
  }
  const cited=new Set<string>(),known=new Set<string>();
  for(const row of rows){
    if(row.status!=='ok'||row.value===null||predatesObservedDay(row))continue;
    if(ids.has(row.observationId))cited.add(row.metric);
    if(row.observedDate===day)known.add(row.metric);
  }
  return candidates[cause].filter(m=>cited.has(m)&&!known.has(m));
}

export function onsetLabel(gap:Gap,focus?:'price'|'promotion_active'):string {
  if(!gap.metrics)return gap.cause==='stockout'?'可售库存':'价格或促销';
  return gap.metrics.filter(m=>!focus||focus===m).map(m=>labels[m]).join('和')||'相关';
}
