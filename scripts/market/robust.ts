import type {DiagnosisCase,Observation,DateWindow} from '../../src/domain/contracts.ts';
import type {Decision} from './generate.ts';

// The two counts may already be products of totals (for equal-rate comparisons).
export function contrast(x:bigint,y:bigint){
  if(x<0n||y<0n)throw Error('Negative count');
  if(x===y)return 0;
  const distance=x>y?x-y:y-x,sum=x+y;
  const units=Number((2_000_000n*distance+sum)/(2n*sum));
  return !units?0:x>y?units:-units;
}
export function signs(values:number[]){
  if(values.length>7||!values.every(v=>Number.isSafeInteger(v)&&Math.abs(v)<=1_000_000))
    throw Error('Invalid weekday contrast');
  const observed=values.reduce((a,b)=>a+b,0),total=2**values.length;
  let tail=0;
  for(let mask=0;mask<total;mask++){
    let value=0;
    for(let i=0;i<values.length;i++)value+=(mask&(1<<i))?values[i]!: -values[i]!;
    if(value>=observed)tail++;
  }
  return {tail,total,keep:values.length>=5&&10*tail<=total};
}

// Restricted to the 14 + 14 design. Passing an incomplete period cannot enable a claim.
export function directionReview(d:DiagnosisCase,rows:Observation[],candidate:Decision){
  if(candidate!=='traffic_decline'&&candidate!=='conversion_decline')return null;
  const conversion=candidate==='conversion_decline';
  const data=new Map<string,bigint|null>();
  for(const r of rows){
    if(r.storeId!==d.storeId||r.skuId!==d.skuId||r.caseId!==d.caseId||r.status!=='ok'||
       (r.metric!=='visitors'&&r.metric!=='paid_orders')||r.value===null||r.value<0||!Number.isSafeInteger(r.value)||
       !r.sourceUpdatedAt||!(Date.parse(r.sourceUpdatedAt)>=Date.parse(r.observedDate)))continue;
    const key=r.observedDate+'|'+r.metric;
    const value=BigInt(r.value);
    data.set(key,data.has(key)&&data.get(key)!==value?null:value);
  }
  function week(w:DateWindow){
    const stats=Array.from({length:7},()=>({days:0,visitors:0n,orders:0n}));
    if(Date.parse(w.end)-Date.parse(w.start)!==13*86400000)return stats;
    for(let n=0;n<14;n++){
      const stamp=new Date(Date.parse(w.start)+n*86400000);
      const date=stamp.toISOString().slice(0,10);
      const visitors=data.get(date+'|visitors'),orders=data.get(date+'|paid_orders');
      if(visitors==null||conversion&&(orders==null||orders>visitors))continue;
      const group=stats[stamp.getUTCDay()]!;
      group.days++;group.visitors+=visitors;group.orders+=orders??0n;
    }
    return stats;
  }
  const pre=week(d.baselineWindow),post=week(d.anomalyWindow);
  const values:number[]=[];
  for(let i=0;i<7;i++){
    const a=pre[i]!,b=post[i]!;
    if(a.days!==2||b.days!==2||conversion&&(!a.visitors||!b.visitors))continue;
    values.push(conversion?contrast(a.orders*b.visitors,b.orders*a.visitors):contrast(a.visitors,b.visitors));
  }
  return {values,...signs(values)};
}
