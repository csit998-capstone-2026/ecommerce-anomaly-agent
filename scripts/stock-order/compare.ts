import assert from 'node:assert/strict';
import {stockTree} from './tree.js';
export const policySet=['plan','reverse','gap','information','pivotal','fixed','adaptive'] as const;
export type Policy=typeof policySet[number];
type Scores={sum:number;worst:number;steps:string[]};
type Node={next:number;size:number;actions:string[];options:{day:number;gain:number;pairs:number}[]};
type Choose=(state:Node)=>number;
const date=(d:string)=>new Date(d+'T00:00:00Z').getUTCDay();

export function salesOrder(r:any,dates:string[]){
  const calendar=new Map<string,number>();
  for(const row of r.observations){
    if(row.metric!=='units_sold'||row.status!=='ok'||row.value===null||
      !(Date.parse(row.sourceUpdatedAt)>=Date.parse(row.observedDate)))continue;
    const key=row.observedDate;
    if(calendar.has(key))assert.equal(calendar.get(key),row.value);
    calendar.set(key,row.value);
  }
  const {start,end}=r.diagnosisCase.baselineWindow;
  const gaps=dates.map(d=>{
    const matched=[...calendar].filter(([k])=>k>=start&&k<=end&&date(k)===date(d));
    if(!matched.length||!calendar.has(d))return -Infinity;
    return matched.reduce((total,[,v])=>total+v,0)/matched.length-calendar.get(d)!;
  });
  return dates.map((_,i)=>i).sort((a,b)=>gaps[b]!-gaps[a]!||a-b);
}
const first=(order:number[]):Choose=>s=>order.find(n=>s.options.some(o=>o.day===n&&o.pairs))!;
function greedy(key:'gain'|'pairs'):Choose{
  return state=>{
    let best=-1,day=-1;
    for(const o of state.options)if(o.pairs&&o[key]>best+1e-12){
      best=o[key];day=o.day;
    }
    return day;
  };
}
function* permutations(remaining:number[]):Generator<number[]>{
  if(!remaining.length){yield [];return}
  for(const d of remaining)for(const rest of permutations(remaining.filter(i=>i!==d)))yield [d,...rest];
}
export function compareOrder(table:string[],plan:number[],gap:number[]){
  const at=stockTree(table);
  const days=Array.from({length:Math.log2(table.length)},(_,i)=>i);
  for(const o of [plan,gap])assert.deepEqual([...o].sort(),days);
  // Score the entire fixed policy, including irrelevant-day skips, before
  // looking up the actual path. Each visited prefix accounts for all its worlds.
  let best:number[]=[],lowest=Infinity,depth=Infinity;
  for(const order of permutations(days)){
    const select=first(order);
    let total=0,worst=0;
    function visit(z:number,p:number,d:number){
      if(total>lowest)return;
      const s=at(z,p);
      if(s.next<0){worst=Math.max(worst,d);return}
      total+=s.size;
      const point=select(s);
      assert.ok(Number.isInteger(point));
      visit(z|1<<point,p,d+1);visit(z,p|1<<point,d+1);
    }
    visit(0,0,0);
    if(total<lowest||total===lowest&&worst<depth){best=order;lowest=total;depth=worst}
  }
  function score(select:Choose):Scores{
    const steps=table.map((label,mask)=>{
      let z=0,p=0,path='';
      while(true){
        const s=at(z,p);
        if(s.actions.length===1){
          assert.equal(s.actions[0],label);
          for(let m=0;m<table.length;m++)if((m&z)===z&&!(m&p))assert.equal(table[m],label);
          return path;
        }
        const i=select(s);
        assert.ok(s.options.some((o:any)=>o.day===i&&o.pairs));
        if(mask&(1<<i))z|=1<<i;else p|=1<<i;
        path+=i;
      }
    });
    return {steps,sum:steps.reduce((n,s)=>n+s.length,0),worst:Math.max(...steps.map(s=>s.length))};
  }
  const result={plan:score(first(plan)),reverse:score(first([...plan].reverse())),gap:score(first(gap)),
    information:score(greedy('gain')),pivotal:score(greedy('pairs')),fixed:score(first(best)),adaptive:score(s=>s.next)};
  assert.equal(result.fixed.sum,lowest);assert.equal(result.fixed.worst,depth);
  assert.equal(result.adaptive.sum,at().sum);assert.equal(result.adaptive.worst,at().worst);
  for(const m of policySet)assert.ok(result[m].sum>=result.adaptive.sum);
  return result;
}
