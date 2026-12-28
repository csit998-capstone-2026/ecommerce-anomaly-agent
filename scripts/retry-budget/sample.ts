import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import type {Metric} from '../../src/domain/contracts.ts';
import type {Offer} from '../grouped-routing.ts';
import {draws} from '../paired-routing-study.ts';

export const schedules={development:{n:64,seed:681703},confirmation:{n:320,seed:892903}} as const;
export type Batch=keyof typeof schedules;
export const states=['independent','quarter','half','threeQuarters','common','wrong','estimates','withdraw','price','missing'] as const;
export type State=typeof states[number];
const mixtures:Partial<Record<State,number>>={independent:0,quarter:.25,half:.5,threeQuarters:.75};
const metrics:Metric[]=['units_sold','visitors','paid_orders','stock_on_hand','price','promotion_active'];
export function generator(seed:number){
  let value=seed>>>0;
  return ()=>{
    value^=value<<13;value^=value>>>17;value^=value<<5;
    return (value>>>0)/4294967296;
  };
}
const input=(seed:number,index:number,j:number)=>({
  version:hash('sha256',JSON.stringify(['retry-check',seed,index,j])),metric:metrics[j%metrics.length]!
});

export function profile(batch:Batch,index:number){
  const {seed,n}=schedules[batch];
  assert.ok(Number.isInteger(index)&&index>=0&&index<n);
  const layer=index%16,k=layer%2===0?4:6,layout=Math.floor(layer/4),ordered=layer%4<2;
  const name=(i:number)=>String([Math.floor(i/2),i%2,i<k/2?0:i,0][layout]!);
  const random=generator((seed+Math.imul(0x9e3779b9,index+1))>>>0);
  const column=(range:number,first:number)=>{
    const values=Array.from({length:k},()=>first+Math.floor(random()*range));
    return ordered?values.sort((a,b)=>a-b):values;
  };
  const cost=column(9,1),p=column(549000,450000);
  const routes=cost.map((price,i)=>({id:'p'+i,group:name(i),p:p[i]!/1e6,cost:price}));
  const budget=6+Math.floor(random()*11);
  const draws=Array.from({length:64},(_,j)=>{
    const mode=random(),solo=routes.map(random),shock=routes.map(random);
    return {...input(seed,index,j),mode,solo,joint:routes.map(o=>shock[Number(o.group)]!)};
  });
  return {batch,index,layer,routes,budget,draws};
}
type Profile=ReturnType<typeof profile>;
export type Scenario={
  index:number;layer:number;state:State;budget:number;theta:number;before:Offer[];after:Offer[];
  truth:Offer[];actual:{version:string;metric:Metric;ok:boolean[]}[]
};
export function scenario(source:Profile,state:State):Scenario{
  assert.ok(states.includes(state));
  const {routes,index,budget,layer,draws}=source,k=routes.length;
  const before=routes.map((o,i)=>({
    id:o.id,cost:o.cost,p:state==='estimates'?routes[k-1-i]!.p:o.p,
    group:state==='missing'?undefined:state==='wrong'?routes[(i+1)%k]!.group:o.group
  }));
  const after=before.map((o,i)=>({...o,cost:o.cost+(state==='price'&&i===index%k?3:0)}))
    .filter((_,i)=>state!=='withdraw'||i!==index%k);
  const theta=mixtures[state]??1;
  const actual=draws.map(({version,metric,mode,solo,joint})=>{
    const shocks=mode<theta?joint:solo;
    return {version,metric,ok:routes.map((q,i)=>shocks[i]!<q.p)};
  });
  return {index,layer,state,budget,theta,before,after,truth:routes.map(o=>({...o})),actual};
}

export function legacy(){
  const original=draws();
  const known=original.filter(e=>e.condition==='known'),ind=original.filter(e=>e.condition==='independent');
  return Array.from({length:96},(_,index)=>{
    const build=(theta:number):Scenario=>{
      const a=known[index*48]!;
      const observed=(theta?known:ind).slice(index*48,index*48+48);
      assert.ok(observed.every(v=>v.profile===index&&v.budget===a.budget));
      return {index,layer:index%4,state:theta?'common':'independent',budget:a.budget,theta,
        before:structuredClone(a.paths),after:structuredClone(a.paths),truth:structuredClone(a.paths),
        actual:observed.map(v=>({...input(20261227,index,v.index),ok:v.truth.map(t=>t.ok)}))};
    };
    return {common:build(1),independent:build(0)};
  });
}
