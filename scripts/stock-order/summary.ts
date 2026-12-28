import assert from 'node:assert/strict';
import {policySet,compareOrder,type Policy} from './compare.ts';
import {arms,random,design} from './cases.ts';
import {decode,type Row} from './trial.ts';

type Path={path:string;sum:number;worst:number};
type Scored={
  arm:string;index:number;before:string;after:string;need:string|null;variable:boolean;
  open:number;variants:number;policy:Record<Policy,Path>;
};
const byPolicy=<T>(fn:(k:Policy)=>T)=>Object.fromEntries(policySet.map(k=>[k,fn(k)])) as Record<Policy,T>;
const measured=(arr:number[])=>arr.reduce((a,b)=>a+b,0);
const count=(arr:Scored[],fn:(r:Scored)=>boolean)=>arr.reduce((n,r)=>n+Number(fn(r)),0);
const round=(n:number)=>Math.round(n*1e6)/1e6;
export function scoreRow(row:Row,cache=new Map<string,ReturnType<typeof compareOrder>>()):Scored|null{
  const t=row.trial;
  if(!t)return null;
  const actions=decode(t);
  // Equivalent tables can reuse optimal policies. The true world cannot
  // change the table, the chosen policy or resolve ties in a method's favour.
  const key=JSON.stringify([t.codes,t.order,t.gap]);
  if(!cache.has(key))cache.set(key,compareOrder(actions,t.order,t.gap));
  const decisions=cache.get(key)!;
  const policy=byPolicy(k=>{
    const {steps,sum,worst}=decisions[k];
    return {path:steps[t.truth]!,sum,worst};
  });
  const selected=actions[t.truth]!,variants=new Set(actions).size;
  return {arm:row.arm,index:row.index,before:row.before,after:t.after,
    need:selected.startsWith('read:')?selected.slice(5):null,variable:variants!==1,
    open:actions.filter(x=>x.startsWith('read:')).length,variants,policy};
}
export function aggregate(rows:Scored[]){
  const n=rows.length;
  const methods=byPolicy(k=>{
    const actual=rows.map(x=>x.policy[k].path.length);
    const effect=actual.map((v,i)=>v-rows[i]!.policy.adaptive.path.length);
    const wins=effect.filter(x=>x>0).length,losses=effect.filter(x=>x<0).length;
    const allSum=measured(rows.map(x=>x.policy[k].sum)),days=measured(actual);
    return {days,mean:n?round(days/n):null,reached1:actual.filter(x=>x<=1).length,
      reached3:actual.filter(x=>x<=3).length,allSum,allMean:n?round(allSum/(64*n)):null,
      worst:n?Math.max(...rows.map(r=>r.policy[k].worst)):null,
      worstSum:measured(rows.map(x=>x.policy[k].worst)),wins,ties:n-wins-losses,losses};
  });
  const newMetric=count(rows,r=>!!r.need);
  return {n,changed:count(rows,r=>r.before!==r.after),newMetric,closed:n-newMetric,
    certain:count(rows,r=>!r.need&&!['normal','incomparable','uncertain','joint'].includes(r.after)),
    variable:count(rows,r=>r.variable),combinations:64*n,openWorlds:measured(rows.map(x=>x.open)),methods};
}
type Pair={index:number;effects:number[]};
export function paired(pairs:Pair[],clusters:number,times:number,seed:number){
  if(!pairs.length)return null;
  const k=pairs[0]!.effects.length;
  const groups=Array.from({length:clusters},()=>({size:0,deltas:new Float64Array(k)}));
  assert.ok(k>0&&Number.isInteger(times)&&times>0);
  for(const {index,effects} of pairs){
    assert.ok(effects.length===k&&effects.every(Number.isFinite)&&groups[index]);
    const group=groups[index]!;group.size++;
    for(let j=0;j<k;j++)group.deltas[j]+=effects[j]!;
  }
  const next=random(String(seed));
  const estimates:number[]=[];
  function value(resample:boolean){
    const sums=new Float64Array(k);
    let n=0;
    for(let i=0;i<clusters;i++){
      const product=groups[resample?Math.floor(next()*clusters):i]!;
      n+=product.size;
      for(let j=0;j<k;j++)sums[j]+=product.deltas[j]!;
    }
    return n?Math.min(...sums)/n:null;
  }
  for(let rep=0;rep<times;rep++){
    const sample=value(true);
    if(sample!==null)estimates.push(sample);
  }
  estimates.sort((a,b)=>a-b);
  const q=(p:number)=>round(estimates[Math.max(0,Math.ceil(estimates.length*p)-1)]!);
  return {days:round(value(false)!),n:pairs.length,products:groups.filter(x=>x.size>0).length,
    valid:estimates.length,interval:estimates.length?[q(.025),q(.975)]:null};
}
type Estimate={n:number;days:number;interval:number[]|null}|null;
type Comparisons=Record<typeof arms[number]|'overall',Estimate>;
export function gate(p:Comparisons){
  const tests={enough:arms.every(k=>(p[k]?.n??0)>=20),
    gain:(p.overall?.days??0)>=.10,positive:(p.overall?.interval?.[0]??0)>0,
    subgroups:arms.every(k=>(p[k]?.days??-1)>=-.05)};
  return {...tests,recommend:Object.values(tests).every(Boolean)};
}
function panel(raw:Row[],scored:Scored[]){
  const excluded:Record<string,number>={};
  for(const r of raw)if(r.status!=='ok')excluded[r.status]=(excluded[r.status]??0)+1;
  const changing=scored.filter(x=>x.variable);
  assert.equal(raw.length,scored.length+measured(Object.values(excluded)));
  return {entered:raw.length,excluded,eligible:aggregate(scored),changing:aggregate(changing)};
}
export function analyze(rows:Row[],times=design.resamples){
  const cache=new Map<string,ReturnType<typeof compareOrder>>();
  const saved=rows.map(row=>scoreRow(row,cache));
  const good=saved.filter((x):x is Scored=>x!==null),fresh=good.filter(x=>x.arm!=='known');
  const subset=(arm:string)=>panel(rows.filter(r=>r.arm===arm),good.filter(r=>r.arm===arm));
  const each=Object.fromEntries(arms.map(k=>[k,subset(k)]));
  const comparison=(group:Scored[])=>paired(group.filter(s=>s.variable).map(s=>({index:s.index,
    effects:policySet.filter(k=>k!=='adaptive').map(k=>s.policy[k].path.length-s.policy.adaptive.path.length)})),
    design.products,times,design.bootstrap);
  const intervals={overall:comparison(fresh),block:comparison(fresh.filter(s=>s.arm==='block')),
    intermittent:comparison(fresh.filter(s=>s.arm==='intermittent')),paid:comparison(fresh.filter(s=>s.arm==='paid'))};
  return {prior:subset('known'),fresh:panel(rows.filter(r=>r.arm!=='known'),fresh),each,intervals,gate:gate(intervals),
    checks:saved.map(s=>s?.policy??null)};
}
