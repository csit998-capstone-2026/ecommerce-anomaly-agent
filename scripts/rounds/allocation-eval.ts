import assert from 'node:assert/strict';
import {allocateRound} from './allocation.js';
import {compareRound} from './screen.js';
import {random} from './simulate.ts';
import type {Outcome} from './fixtures.ts';

type Product={skuId:string,before:number,delta:number,minimum:number,daily:number[]};
export const methods=['volume','votes','residual','fallback','swap','plan'] as const;
export type Method=typeof methods[number];
export type Choice={slots:number;pct:number;required:number;exact:boolean;states:number;enumerated:number;
  choices:Record<Method,string[]>};
type Pick={index:number[];units:number;remaining:number};
function better(a:Pick,b:Pick){
  if(a.remaining!==b.remaining)return a.remaining>b.remaining;
  if(a.units!==b.units)return a.units>b.units;
  for(let i=0;i<a.index.length;i++)if(a.index[i]!==b.index[i])return a.index[i]!<b.index[i]!;
  return false;
}
const sum=(a:number[])=>a.reduce((v,w)=>v+w,0);
const without=(daily:number[])=>Math.min(...daily.map((_,i)=>sum(daily.filter((_,j)=>j!==i))));

export function proposals(pool:Product[],sizes=[1,3,5],thresholds=[80,90,95,100]){
  // The reference evaluator is for the 24-product small integer fixtures.
  const rows=[...pool].sort((a,b)=>b.delta-a.delta||a.before-b.before||(a.skuId<b.skuId?-1:1));
  assert.ok(rows.length<=24&&rows.every(r=>r.minimum===without(r.daily)&&r.daily.every(n=>Number.isSafeInteger(n)&&Math.abs(n)<1000000)));
  const ids=(v:Pick)=>v.index.map(i=>rows[i]!.skuId);
  const indices=rows.map((_,i)=>i);
  const pick=(I:number[])=>{
    const index=[...I].sort((a,b)=>a-b);
    return {index,units:sum(index.map(i=>rows[i]!.delta)),remaining:sum(index.map(i=>rows[i]!.minimum))};
  };
  function improve(base:Pick,min:number){
    let current=base;
    while(true){
      let next=current;
      for(const gone of current.index)for(const add of indices){
        if(current.index.includes(add))continue;
        const candidate=pick(current.index.map(v=>v===gone?add:v));
        if(candidate.units>=min&&better(candidate,next))next=candidate;
      }
      if(next===current)return current;
      current=next;
    }
  }
  return sizes.flatMap(slots=>{
    const k=Math.min(slots,rows.length);
    const volume=pick(indices.slice(0,k));
    const votes=pick([...indices].sort((a,b)=>compareRound(rows[a],rows[b])).slice(0,k));
    const residual=pick([...indices].sort((a,b)=>rows[b]!.minimum-rows[a]!.minimum).slice(0,k));
    const targets=thresholds.map(pct=>({pct,min:Math.ceil(pct*volume.units/100),best:volume}));
    // Fully enumerate complete sets. No state merging or prefix pruning here.
    let enumerated=0;
    const selected:number[]=[];
    function visit(start:number){
      if(selected.length===k){
        enumerated++;
        const v=pick(selected);
        for(const t of targets)if(v.units>=t.min&&better(v,t.best))t.best=v;
        return;
      }
      for(let i=start;i<=rows.length-k+selected.length;i++){
        selected.push(i);visit(i+1);selected.pop();
      }
    }
    visit(0);
    return targets.map(({pct,min:required,best}):Choice=>{
      const value=k?allocateRound(rows,k,pct):{ids:[],states:0,required:0n,exact:true};
      assert.equal(BigInt(required),value.required);
      const swap=improve(volume,required);
      assert.ok(!better(swap,best));
      assert.deepEqual(value.ids,ids(value.exact?best:volume));
      return {slots,pct,required,enumerated,states:value.states,exact:value.exact,
        choices:{volume:ids(volume),votes:ids(votes),residual:ids(residual),
          fallback:ids(residual.units>=required?residual:volume),swap:ids(swap),plan:value.ids}};
    });
  });
}

export type Score={units:number;remaining:number;net:number;lost:number;meets:number};
export function score(v:Choice,pool:Product[],truth:Map<string,Outcome>){
  assert.ok(pool.every(p=>truth.has(p.skuId)));
  const map=new Map(pool.map(x=>[x.skuId,x]));
  return Object.fromEntries(methods.map(key=>{
    const names=v.choices[key];
    assert.equal(new Set(names).size,Math.min(v.slots,pool.length));assert.equal(new Set(names).size,names.length);
    const units=sum(names.map(s=>map.get(s)!.delta));
    const remaining=sum(names.map(s=>map.get(s)!.minimum));
    const lost=sum(names.map(s=>truth.get(s)!.lost)),net=sum(names.map(s=>truth.get(s)!.net));
    const meets=Number(units>=v.required);
    if(key!=='votes'&&key!=='residual')assert.equal(meets,1);
    return [key,{units,remaining,lost,net,meets}];
  })) as Record<Method,Score>;
}

export function comparePairs(a:number[],b:number[]){
  assert.ok(a.length===b.length&&a.length>0&&a.length%4===0);
  const draw=random(828172);
  const delta=a.map((v,i)=>v-b[i]!);
  const boot=Array.from({length:2000},()=>{
    let total=0;
    for(let i=0;i<delta.length;i++)total+=delta[4*Math.floor(draw()*(delta.length/4))+i%4]!;
    return total/delta.length;
  }).sort((x,y)=>x-y);
  return {mean:sum(delta)/delta.length,low:boot[49]!,high:boot[1949]!,win:delta.filter(x=>x>0).length,
    tie:delta.filter(x=>x===0).length,loss:delta.filter(x=>x<0).length};
}
type Pair=ReturnType<typeof comparePairs>;
export function gate(pilot:Pair[],confirm:Pair[],ratios:number[],fallbacks:number){
  assert.equal(pilot.length,3);assert.equal(confirm.length,3);assert.ok(ratios.length);
  return pilot.every(p=>p.mean>0)&&confirm.every(p=>p.mean>0&&p.low>0)&&ratios.every(r=>r>=.90)&&fallbacks===0;
}
