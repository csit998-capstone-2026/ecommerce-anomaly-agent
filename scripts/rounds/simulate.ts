// Each store is one independent draw. All five conditions use the same
// potential series for a SKU. Only the exported daily CSV reaches the queue.
export const batches={development:{n:48,seed:271298},confirmation:{n:240,seed:281298}};
export type Batch=keyof typeof batches;
export const causes=['normal','persistent','late','spike','one','recovered'] as const;
export type Cause=typeof causes[number];
export const conditions=['mix','spike','persistent','late','common'] as const;
export type Condition=typeof conditions[number];
export type Item={skuId:string;cause:Cause;mean:number;week:number[];loss:number;expected:number;
  before:number[];after:number[];beforeBase:number[];afterBase:number[]};
export type Simulated={text:string;truth:Item[]};
export const strata=(i:number)=>i%4;

export function random(seed:number){
  return ()=>{
    seed=(seed+0x6D2B79F5)|0;
    let t=Math.imul(seed^seed>>>15,1|seed);
    t^=t+Math.imul(t^t>>>7,61|t);
    return ((t^t>>>14)>>>0)/4294967296;
  };
}
const field=['date','store_id','sku_id','units_sold','paid_orders','visitors','stock_on_hand','price','promotion_active'];
const week=Array.from({length:14},(_,i)=>new Date(Date.UTC(2025,7,4+i)).toISOString().slice(0,10));
const indices=Array.from({length:36},(_,i)=>i);
export function storeWeek(batch:Batch,id:number):Record<Condition,Simulated>{
  const plan=batches[batch];
  if(!plan||!Number.isInteger(id)||id<0||id>=plan.n)throw RangeError('Store outside batch');
  const next=random(plan.seed+Math.imul(id+1,0x9e3779b9));
  const draw=(n:number)=>Math.floor(next()*n);
  const fluctuation=()=>{
    let v=-6;
    for(let i=0;i<12;i++)v+=next();
    return Math.max(-2.5,Math.min(2.5,v));
  };
  const weekend=strata(id)%2?1.9:1.1,noise=strata(id)>=2?.22:.065;
  const order=[...indices],common=draw(7);
  for(let end=order.length-1;end>0;end--){
    const pick=draw(end+1);
    [order[pick],order[end]]=[order[end]!,order[pick]!];
  }
  const store='S'+String(id+1).padStart(3,'0');
  const raw=indices.map(i=>{
    const mean=Math.min(480,Math.round(1000*10*48**next())/1000),loss=(25+draw(46))/100;
    const skuId='P'+String(i+1).padStart(2,'0');
    const week=[1,.97,1.03,.94,1.1,weekend,weekend];
    const amounts=()=>week.map(factor=>{
      const expected=mean*factor;
      const intensity=expected*(1+noise*fluctuation());
      return Math.max(0,Math.round(intensity+Math.sqrt(intensity)*fluctuation()));
    });
    return {mean,loss,skuId,week,beforeBase:amounts(),afterBase:amounts(),at:draw(7),late:5+draw(2),
      bonus:Math.round(mean*(1.5+4*next())),price:15+draw(156)};
  });
  function label(rank:number,name:Condition){
    if(name==='mix'||name==='common')return causes[rank%6]!;
    return rank<21?name:causes.filter(v=>v!==name)[(rank-21)%5]!;
  }
  function make(name:Condition):Simulated{
    const lines=[field.join(',')];
    const truth=raw.map(({at,late,bonus,price,...t},i)=>{
      const {skuId,mean,week:pattern,loss,beforeBase,afterBase}=t;
      const cause=label(order[i]!,name);
      const before=beforeBase.map((n,j)=>cause==='spike'&&at===j?n+bonus:n);
      const after=afterBase.map((n,j)=>{
        const reduced=cause==='persistent'||cause==='late'&&j>=late||cause==='recovered'&&j<4;
        const value=cause==='one'&&j===at?0:reduced?Math.round(n*(1-loss)):n;
        return name==='common'&&j===common?Math.round(value*.15):value;
      });
      [...before,...after].forEach((n,j)=>{
        const orders=Math.ceil(.8*n);
        lines.push([week[j],store,skuId,n,orders,Math.max(1,orders*12),Math.max(10,n*3),price,0].join(','));
      });
      // No future label or hidden purchase intent is included in lines.
      const expected=cause==='persistent'||cause==='late'?pattern.reduce((a,b)=>a+b,0)*mean*loss:0;
      return {...t,before,after,cause,expected};
    });
    return {text:lines.join('\n')+'\n',truth};
  }
  return Object.fromEntries(conditions.map(c=>[c,make(c)])) as Record<Condition,Simulated>;
}
