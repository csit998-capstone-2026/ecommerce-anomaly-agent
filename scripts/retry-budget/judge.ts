import assert from 'node:assert/strict';
import {type Scored,limits,strategies} from './score.ts';
import {generator,states,type State} from './sample.ts';

type Capped=typeof limits[number];
type Method=typeof strategies[number];
const r=(v:number)=>Math.round(v*1e12)/1e12;
const sum=(v:number[])=>v.reduce((n,x)=>n+x,0);
const mean=(v:number[])=>r(sum(v)/v.length);
function group<K extends string,V>(keys:readonly K[],fn:(k:K)=>V){
  return Object.fromEntries(keys.map(k=>[k,fn(k)])) as Record<K,V>;
}
export function pairedLoss(delta:number[],strata:number[]){
  assert.ok(delta.length>0&&delta.length===strata.length&&delta.every(Number.isFinite));
  assert.ok(strata.every(Number.isInteger));
  const cells=[...Map.groupBy(delta,(_d,i)=>strata[i]!).values()];
  const random=generator(843107);
  const means=Array.from({length:2000},()=>{
    let total=0;
    for(const cell of cells)for(let j=0;j<cell.length;j++)total+=cell[Math.floor(random()*cell.length)]!;
    return r(total/delta.length);
  }).sort((a,b)=>a-b);
  return {difference:mean(delta),interval:[means[50]!,means[1950]!] as [number,number],
    better:delta.filter(x=>x>0).length,tied:delta.filter(x=>x===0).length,worse:delta.filter(x=>x<0).length};
}
type Criteria={gain:number;referenceLower:number;singleLower:number;halfGain:number;zeroBreaches:boolean;
  missingMatches:boolean;worst:number};
export function adopt(values:Criteria){
  const pass={gain:values.gain>=.001,referenceLower:values.referenceLower>0,singleLower:values.singleLower>0,
    halfGain:values.halfGain>0,zeroBreaches:values.zeroBreaches,missingMatches:values.missingMatches,worst:values.worst>=-.005};
  const failed=Object.keys(pass).filter(k=>!pass[k as keyof Criteria]||
    typeof values[k as keyof Criteria]==='number'&&!Number.isFinite(values[k as keyof Criteria]));
  return {values,failed,passed:failed.length===0};
}

export function regrets(a:Scored,b:Scored,method:Capped){
  assert.ok(a.index===b.index&&a.layer===b.layer&&a.state==='independent'&&b.state==='common'&&a.n===b.n);
  assert.equal(a.methods[method].selection,b.methods[method].selection);
  const loss=(k:'success'|'uniform')=>r(Math.max(0,a.methods.oracle[k]-a.methods[method][k],
    b.methods.oracle[k]-b.methods[method][k]));
  return {actual:loss('success'),uniform:loss('uniform')};
}
function validate(x:Scored){
  const {methods:m,n,cap,firstCost}=x;
  const base=m.reference;
  assert.ok(n>0&&n===base.options.reduce((s,[,v])=>s+v,0));
  assert.equal(base.cost,n*firstCost+base.initialFailed*cap);
  assert.equal(base.reads,Number(firstCost>0)*n+(cap?base.initialFailed:0));
  assert.equal(base.withoutRetry,cap?0:base.initialFailed);
  assert.ok(firstCost+cap<=x.budget);
  for(const method of strategies){
    const v=m[method];
    assert.equal(v.good-base.good,v.better-v.worse);
    assert.ok(v.expected<=x.budget+1e-12&&v.success>=0&&v.success<=1);
    assert.ok(v.reads<=2*n&&v.cost<=x.budget*n);
    if(method==='previousBoth'||method==='previousRetry')continue;
    assert.ok(v.cost<=base.cost&&v.expected<=base.expected+1e-12&&v.reads===base.reads&&v.over===0);
    assert.ok(v.success<=m.oracle.success+1e-12&&v.uniform<=m.oracle.uniform+1e-12);
    if(x.state==='missing'&&method!=='oracle')assert.deepEqual(v,base);
  }
}
function totals(rows:Scored[]){
  const n=sum(rows.map(x=>x.n));
  function method(m:Method){
    const all=rows.map(x=>x.methods[m]);
    const count=(k:'cost'|'good'|'reads'|'initialFailed'|'withoutRetry'|'over'|'better'|'worse')=>sum(all.map(x=>x[k]));
    return {success:mean(all.map(x=>x.success)),expected:mean(all.map(x=>x.expected)),
      uniform:mean(all.map(x=>x.uniform)),uniformCost:mean(all.map(x=>x.uniformCost)),
      good:count('good'),rate:r(count('good')/n),better:count('better'),worse:count('worse'),
      reads:count('reads'),initialFailed:count('initialFailed'),withoutRetry:count('withoutRetry'),
      cost:count('cost'),meanCost:r(count('cost')/n),over:count('over')};
  }
  const mixed=rows.filter(x=>x.split),metrics=group(strategies,method);
  const gain=r(metrics.balanced.success-metrics.reference.success);
  return {n,profiles:rows.length,split:mixed.length,mislabeled:rows.filter(x=>x.mislabeled).length,
    noFirst:rows.filter(x=>!x.first).length,noBackup:rows.filter(x=>x.first&&!x.reference).length,
    meanShift:mixed.length?mean(mixed.map(x=>x.deviation)):0,
    maxShift:Math.max(0,...mixed.map(x=>x.deviation)),gain,methods:metrics};
}
export function summary(rows:Scored[],n:number,legacy:boolean){
  const keys:readonly State[]=legacy?['independent','common']:states;
  assert.equal(rows.length,n*keys.length);
  for(const [k,item] of rows.entries()){
    assert.equal(item.index,Math.floor(k/keys.length));assert.equal(item.state,keys[k%keys.length]);
    assert.equal(item.layer,item.index%(legacy?4:16));assert.equal(item.n,legacy?48:64);
    validate(item);
  }
  const scenarios=group(keys,k=>rows.filter(x=>x.state===k));
  const cases=group(keys,k=>totals(scenarios[k]));
  const stratum=scenarios.common.map(x=>x.layer);
  const risks=group(limits,m=>scenarios.independent.map((a,i)=>regrets(a,scenarios.common[i]!,m)));
  const primary=group(limits,m=>({actual:mean(risks[m].map(x=>x.actual)),uniform:mean(risks[m].map(x=>x.uniform))}));
  const paired=group(limits,m=>pairedLoss(risks[m].map((x,i)=>r(x.actual-risks.balanced[i]!.actual)),stratum));
  const values={gain:paired.reference.difference,referenceLower:paired.reference.interval[0],singleLower:paired.single.interval[0],
    halfGain:paired.half.difference,zeroBreaches:keys.every(k=>limits.every(m=>cases[k].methods[m].over===0)),
    missingMatches:legacy||scenarios.missing.every(v=>v.methods.balanced.selection===v.methods.reference.selection),
    worst:Math.min(...keys.filter(k=>k!=='missing').map(k=>cases[k].gain))};
  return {profiles:n,cases,primary,paired,decision:legacy?null:adopt(values)};
}
