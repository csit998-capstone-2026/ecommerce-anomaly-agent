import {hash} from 'node:crypto';
import assert from 'node:assert/strict';
import {planRead} from '../../src/algorithms/read-routing.ts';
import {choose,type Offer} from '../grouped-routing.ts';
import {bucketFor,engine} from './recommend.ts';
import {retryMethods,retrySlots} from './choice.js';
import type {Scenario} from './sample.ts';

export const limits=['reference','conservative','average','half','single','balanced'] as const;
export const strategies=[...limits,'previousRetry','previousBoth','oracle'] as const;
type Method=typeof strategies[number];
assert.deepEqual(retryMethods,[...limits]);
const constrained=(name:Method)=>name!=='previousRetry'&&name!=='previousBoth';
const stamp=(v:unknown)=>hash('sha256',JSON.stringify(v));
const round=(n:number)=>Math.round(n*1e12)/1e12;
type Branch={ids:string[];i:number;j:number;first:number;backup:number;success:number;expected:number};

export function evaluateBranch(s:Scenario,ids:string[]):Branch{
  assert.ok(ids.length<=2&&ids.length===new Set(ids).size);
  if(!ids.length)return {ids,i:-1,j:-1,first:0,backup:0,success:0,expected:0};
  const first=s.before.find(o=>o.id===ids[0]);
  const retry=s.after.find(o=>o.id===ids[1]);
  assert.ok(first&&(!ids[1]||retry));
  const i=s.truth.findIndex(o=>o.id===first.id),j=s.truth.findIndex(o=>o.id===retry?.id);
  assert.ok(i>=0&&(!retry||j>=0));
  const a=s.truth[i]!,b=s.truth[j];
  const backup=retry?.cost??0;
  assert.ok(first.cost+backup<=s.budget);
  const independent=1-(1-a.p)*(1-(b?.p??0));
  const success=b&&b.group===a.group?s.theta*Math.max(a.p,b.p)+(1-s.theta)*independent:independent;
  return {ids,i,j,first:first.cost,backup,success,expected:first.cost+(1-a.p)*backup};
}

function outcome(branch:Branch,ok:boolean[]){
  const {i,j,first,backup}=branch;
  const failed=i>=0&&!ok[i],again=failed&&j>=0;
  return {hit:i>=0&&(ok[i]||again&&ok[j])?1:0,fail:failed?1:0,miss:failed&&!again?1:0,
    cost:first+(again?backup:0),reads:Number(i>=0)+Number(again)};
}
const empty=()=>({cap:0,reference:null,reason:'no_backup',models:{},alternatives:[]});
function quote(before:Offer[],after:Offer[],budget:number){
  const first=planRead(before,budget,2)?.ids[0];
  const failed=before.find(o=>o.id===first);
  const plan=failed?engine.plan(after,budget-failed.cost,failed):empty();
  function old(grouped:boolean){
    const method=grouped?'both':'retry';
    const id=choose(before,budget,method);
    const offer=before.find(o=>o.id===id);
    if(!offer)return [];
    const backup=choose(after,budget-offer.cost,method,offer);
    return backup?[offer.id,backup]:[offer.id];
  }
  const retry=old(false),both=old(true);
  const choices=(slot:number,method:Exclude<Method,'oracle'>)=>{
    if(method==='previousRetry')return retry;
    if(method==='previousBoth')return both;
    if(!first)return [];
    const next=engine.pick(plan,method,slot);
    return next?[first,next]:[first];
  };
  return {first,plan,choices};
}

function upper(s:Scenario,first:string|undefined,cap:number){
  if(!first)return [];
  const live=s.after.filter(o=>o.id!==first&&o.cost<=cap);
  if(!live.length)return [first];
  const options=live.map(o=>evaluateBranch(s,[first,o.id]));
  return options.sort((a,b)=>b.success-a.success||a.backup-b.backup||
    (a.ids[1]!<b.ids[1]!?-1:a.ids[1]===b.ids[1]?0:1))[0]!.ids;
}

export function score(s:Scenario){
  const {first,plan,choices}=quote(s.before,s.after,s.budget);
  const {reference,cap}=plan;
  const oracle=upper(s,first,cap),ceiling=evaluateBranch(s,oracle).success;
  const n=s.actual.length;
  assert.ok(n>0&&s.actual.every(row=>row.ok.length===s.truth.length&&row.ok.every(v=>typeof v==='boolean')));
  const buckets=s.actual.map(x=>first?bucketFor(x.version,x.metric,first):0);
  const ref=evaluateBranch(s,choices(0,'reference'));
  assert.equal(ref.backup,cap);
  const baseline=s.actual.map(x=>outcome(ref,x.ok));
  function metric(name:Method){
    const memo=new Map<string,Branch>();
    const grid=Array.from({length:retrySlots},(_,slot)=>{
      const ids=name==='oracle'?oracle:choices(slot,name);
      const key=JSON.stringify(ids);
      if(!memo.has(key))memo.set(key,evaluateBranch(s,ids));
      const b=memo.get(key)!;
      if(constrained(name)){
        assert.equal(b.ids[0],first);assert.ok(b.backup<=cap&&b.success<=ceiling+1e-12);
        assert.equal(b.ids.length,ref.ids.length);
      }
      return b;
    });
    let good=0,cost=0,reads=0,initialFailed=0,withoutRetry=0,better=0,worse=0,over=0;
    let success=0,expected=0;
    const chosen:string[][]=[],result:number[][]=[];
    const counts=new Map<string,number>();
    for(const [i,item] of s.actual.entries()){
      const path=grid[buckets[i]!]!,r=outcome(path,item.ok),base=baseline[i]!;
      if(r.cost>base.cost)over++;
      if(constrained(name))assert.ok(r.cost<=base.cost&&r.reads===base.reads&&r.fail===base.fail);
      assert.ok(r.cost<=s.budget);
      if(r.hit>base.hit)better++;if(r.hit<base.hit)worse++;
      good+=r.hit;cost+=r.cost;reads+=r.reads;initialFailed+=r.fail;withoutRetry+=r.miss;
      success+=path.success;expected+=path.expected;
      chosen.push(path.ids);result.push([r.hit,r.reads,r.cost]);
      const key=path.ids.join('>');
      counts.set(key,(counts.get(key)??0)+1);
    }
    const options=[...counts].sort(([a],[b])=>a===b?0:a<b?-1:1);
    return {good,cost,reads,initialFailed,withoutRetry,over,better,worse,
      success:round(success/n),expected:round(expected/n),
      uniform:round(grid.reduce((v,o)=>v+o.success,0)/retrySlots),uniformCost:round(grid.reduce((v,o)=>v+o.expected,0)/retrySlots),
      options,selection:stamp(chosen),result:stamp(result)};
  }
  const methods=Object.fromEntries(strategies.map(m=>[m,metric(m)])) as Record<Method,ReturnType<typeof metric>>;
  if(s.state==='missing')for(const m of limits)assert.deepEqual(methods[m],methods.reference);
  const split=plan.reason==='ready'&&plan.models.balanced.parts.length===2;
  const measured=methods.balanced.options;
  let deviation=0;
  if(split){
    const part=plan.models.balanced.parts[0];
    const actual=measured.find(([id])=>id.endsWith('>'+part.id))?.[1]??0;
    deviation=round(Math.abs(actual/n-part.n/retrySlots));
  }
  const mislabeled=s.before.some((x,i)=>s.before.some((y,j)=>(x.group===y.group)!==(s.truth[i]!.group===s.truth[j]!.group)));
  return {index:s.index,layer:s.layer,state:s.state,n,first:first??null,cap,reference,split,deviation,mislabeled,
    budget:s.budget,firstCost:ref.first,weights:split?plan.models.balanced.parts:[],inputs:stamp(s),methods};
}

export type Scored=ReturnType<typeof score>;
