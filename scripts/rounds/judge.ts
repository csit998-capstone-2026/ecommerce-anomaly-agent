import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import * as csv from '../../web/daily-csv.js';
import {scanStore,compareRound} from './screen.js';
import {random,type Condition,type Simulated} from './simulate.ts';

export const controls=['volume','ratio','minimum','votes','median','trimmed','recent'] as const;
export const methods=[...controls,'stable','upper'] as const;
export const sizes=[1,3,5] as const;
type Control=typeof controls[number];
type Method=typeof methods[number];
type Capacity=typeof sizes[number];
type Row={skuId:string;delta:number;before:number;minimum:number;support:number;daily:number[]};
type Score={n:number;covered:number;observed:number;active:number;shared:number};
const scale=10_000_000; // exact sums for three decimal intensities and two decimal factors and shocks
const total=(a:number[])=>a.reduce((sum,v)=>sum+v,0);
const blank=():Score=>({n:0,covered:0,observed:0,active:0,shared:0});
function sum(rows:Score[]){
  const out=blank();
  for(const row of rows)for(const key of Object.keys(out) as (keyof Score)[]){
    out[key]+=row[key];assert.ok(Number.isSafeInteger(out[key])&&out[key]>=0);
  }
  return out;
}
const volume=(a:Row,b:Row)=>b.delta-a.delta||a.before-b.before||
  (a.skuId===b.skuId?0:a.skuId<b.skuId?-1:1);

export function orderProducts(pool:Row[]){
  const scores=pool.map(p=>{
    const sorted=[...p.daily].sort((a,b)=>a-b);
    return {...p,median:sorted[3]!,trimmed:total(sorted.slice(1,6)),recent:total(p.daily.slice(-3))};
  });
  type Candidate=typeof scores[number];
  const rank=(compare:(a:Candidate,b:Candidate)=>number)=>
    [...scores].sort((a,b)=>compare(a,b)||volume(a,b)).map(r=>r.skuId);
  return {volume:rank(volume),ratio:rank((a,b)=>Number(BigInt(b.delta)*BigInt(a.before)-BigInt(a.delta)*BigInt(b.before))),
    minimum:rank((a,b)=>b.minimum-a.minimum),votes:rank((a,b)=>b.support-a.support),
    median:rank((a,b)=>b.median-a.median),trimmed:rank((a,b)=>b.trimmed-a.trimmed),
    recent:rank((a,b)=>b.recent-a.recent),stable:rank(compareRound)};
}
export function comparePicks(pool:Row[],truth:{skuId:string;expected:number}[]){
  const blind=orderProducts(pool);
  const target=new Map(truth.map(v=>[v.skuId,Math.round(v.expected*scale)]));
  assert.equal(target.size,truth.length);
  const available=new Map(pool.map(v=>[v.skuId,v.delta]));
  assert.equal(available.size,pool.length);
  for(const x of target.values())assert.ok(Number.isSafeInteger(x)&&x>=0);
  for(const id of available.keys())assert.ok(target.has(id));
  const order={...blind,upper:[...pool].sort((a,b)=>target.get(b.skuId)!-target.get(a.skuId)!||volume(a,b)).map(v=>v.skuId)};
  const picks=Object.fromEntries(methods.map(m=>[m,order[m].slice(0,5)])) as Record<Method,string[]>;
  function measure(m:Method,k:Capacity){
    const first=picks.volume.slice(0,k);
    return sum(picks[m].slice(0,k).map(id=>({n:1,covered:target.get(id)!,observed:available.get(id)!,
      active:+(target.get(id)!>0),shared:+first.includes(id)})));
  }
  const byK=Object.fromEntries(sizes.map(k=>[k,Object.fromEntries(methods.map(m=>[m,measure(m,k)]))])) as
    Record<Capacity,Record<Method,Score>>;
  const all=total([...target.values()]);
  return {count:pool.length,all,excluded:all-total(pool.map(p=>target.get(p.skuId)!)),picks,byK};
}
type Result=ReturnType<typeof comparePicks>;
export function record(store:number,scenario:Condition,data:Simulated){
  const input=scanStore(data.text,csv);
  assert.equal(input.total,data.truth.length);
  assert.equal(input.comparable,data.truth.length);
  return {store,scenario,hash:hash('sha256',data.text),...comparePicks(input.candidates,data.truth)};
}
export function totals(rows:Result[],k:Capacity){
  assert.ok(rows.length>0);
  const counts=Object.fromEntries(methods.map(m=>[m,sum(rows.map(t=>t.byK[k][m]))])) as Record<Method,Score>;
  return {n:rows.length,eligible:total(rows.map(t=>t.count)),all:total(rows.map(t=>t.all)),excluded:total(rows.map(t=>t.excluded)),scores:counts};
}
export function choose(t:ReturnType<typeof totals>){
  const {scores:s}=t;
  return [...controls].sort((a,b)=>s[b].covered-s[a].covered||s[b].observed-s[a].observed)[0]!;
}
// Rows are in store order. Each resampled store carries its two paired results.
export function paired(rows:Result[],against:Control,k:Capacity){
  const n=rows.length;
  assert.ok(n>0&&n%4===0);
  const differences=rows.map(r=>r.byK[k].stable.covered-r.byK[k][against].covered);
  const rng=random(819298),samples=[];
  for(let iteration=0;iteration<2000;iteration++){
    let difference=0;
    for(let i=0;i<n;i++)difference+=differences[i%4+4*Math.floor(rng()*n/4)]!;
    samples.push(difference/(n*scale));
  }
  samples.sort((a,b)=>a-b);
  const better=differences.filter(v=>v>0).length,worse=differences.filter(v=>v<0).length;
  return {against,n,gain:total(differences)/(n*scale),better,worse,tied:n-better-worse,
    interval:[samples[49]!,samples[1949]!]};
}
type Aggregate=Record<Method,Pick<Score,'covered'|'observed'>>;
export function adopt({development,confirmation,fixed,intervals,pressure}:{
  development:Aggregate;confirmation:Aggregate;fixed:Control;intervals:number[][];pressure:Aggregate[]
}){
  return [development,confirmation].every(s=>s.stable.covered>s.volume.covered&&
    s.stable.covered>s[fixed].covered&&s.stable.observed*10>=s.volume.observed*9)&&
    intervals.length===2&&intervals.every(v=>v[0]!>0)&&pressure.length===4&&
    pressure.every(t=>t.stable.covered*10>=t.volume.covered*9);
}
