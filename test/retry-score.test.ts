import assert from 'node:assert/strict';
import test from 'node:test';
import {hash} from 'node:crypto';
import {profile,scenario,type Scenario} from '../scripts/retry-budget/sample.ts';
import {score,strategies,limits,evaluateBranch} from '../scripts/retry-budget/score.ts';
import {bucketFor} from '../scripts/retry-budget/recommend.ts';
import {scoreRequest,type Event} from '../scripts/paired-routing-study.ts';

function sample():Scenario{
  const before=[{id:'A',cost:1,p:.9,group:'X'},{id:'B',cost:2,p:.95,group:'X'},{id:'C',cost:2,p:.80,group:'Y'}];
  const actual=Array.from({length:64},(_,i)=>({version:hash('sha256','example-'+i),metric:'units_sold' as const,ok:[false,false,true]}));
  return {index:0,layer:0,state:'common',theta:1,budget:3,before,after:before,truth:before,actual};
}
const close=(x:number,y:number)=>assert.ok(Number.isFinite(x)&&Math.abs(x-y)<=2e-10,[x,y].join(' / '));

test('B16–20: correct branch prices, dependent success, actual stable buckets and uniform regret are separate',()=>{
  const row=sample();
  const x=score(row);
  const crossings=row.actual.filter(s=>bucketFor(s.version,s.metric,'A')>=21).length;
  assert.ok(crossings>0&&crossings<64&&crossings!==43);
  assert.equal(x.n,64);assert.equal(x.first,'A');assert.equal(x.cap,2);assert.equal(x.reference,'B');
  assert.equal(x.split,true);assert.equal(x.methods.reference.good,0);
  const b=x.methods.balanced;
  assert.equal(b.initialFailed,64);assert.equal(b.reads,128);
  assert.equal(b.good,crossings);assert.equal(b.better,crossings);assert.equal(b.worse,0);
  assert.equal(b.cost,192);assert.equal(b.over,0);assert.equal(b.withoutRetry,0);
  assert.equal(b.expected,1.2);close(b.success,.95+.03*crossings/64);
  close(b.uniform,.95+.03*43/64);close(x.methods.oracle.success,.98);
  const y=score({...row,theta:0,state:'independent'});
  close(y.methods.balanced.success,.995-.015*crossings/64);
  close(y.methods.oracle.success,.995);
  assert.equal(b.selection,y.methods.balanced.selection);
  const z=score({...row,theta:.25,state:'quarter'});
  close(z.methods.balanced.success,.75*y.methods.balanced.success+.25*b.success);
  const same=score({...row,actual:row.actual.map(r=>({...r,ok:[true,true,true]}))});
  for(const name of limits){
    const m=same.methods[name];assert.equal(m.good,64);assert.equal(m.reads,64);assert.equal(m.cost,64);
    assert.equal(m.initialFailed,0);assert.equal(m.selection,x.methods[name].selection);
  }
  assert.notEqual(b.result,same.methods.balanced.result);
});
test('B16–20: compare every capped branch to the actual original fallback; no hidden outcomes enter either choice',()=>{
  const row=sample();
  for(const s of [
    {...row,budget:0},{...row,budget:1},{...row,after:[]},
    {...row,after:row.before.map(r=>({...r,cost:r.id==='C'?9:r.cost}))}
  ]){
    const v=score(s);
    for(const m of limits){
      assert.equal(v.methods[m].over,0);
      assert.ok(v.methods[m].cost<=v.methods.reference.cost);
      assert.ok(v.methods[m].reads<=v.methods.reference.reads);
    }
    if(!s.budget){
      assert.equal(v.first,null);assert.equal(v.methods.reference.reads,0);
      assert.equal(v.methods.balanced.withoutRetry,0);
      assert.equal(v.methods.balanced.success,0);
    }else if(s.budget===1||!s.after.length)assert.equal(v.methods.balanced.withoutRetry,64);
  }
  const withTruth=score({...row,truth:row.truth.map(r=>({...r,p:.1,group:'one'}))});
  for(const m of strategies.filter(name=>name!=='oracle'))assert.equal(withTruth.methods[m].selection,score(row).methods[m].selection);
  for(const ids of [['A','A'],['NO'],['A','B','C'],['A','NO']])assert.throws(()=>evaluateBranch(row,ids));
  assert.throws(()=>evaluateBranch({...row,budget:2},['A','B']));
  assert.throws(()=>evaluateBranch({...row,after:row.after.slice(0,1)},['A','B']));
  assert.throws(()=>evaluateBranch({...row,after:row.after.map(o=>({...o,cost:o.cost+1}))},['A','B']));
});
test('B17 B18: published scores agree with an independent implementation on frozen toy quotes',()=>{
  const s=sample();
  const prices=[.25,.5,1,0];
  for(const theta of prices){
    const v=score({...s,theta});
    for(const [k,ref] of [['reference','independent'],['previousRetry','retry'],['previousBoth','both']] as const){
      const trials=s.actual.map(({ok},index)=>{
        const event:Event={paths:s.before,budget:3,profile:0,index,condition:'known',mixture:theta,
          truth:s.truth.map((o,i)=>({group:o.group!,p:o.p,ok:ok[i]!}))};
        return scoreRequest(event,ref);
      });
      const a=v.methods[k];close(a.success,trials[0]!.success);close(a.expected,trials[0]!.expected);
      for(const key of ['cost','reads','good'] as const)assert.equal(a[key],trials.reduce((n,r)=>n+r[key==='good'?'ok':key],0));
    }
  }
});
test('B21: missing group labels reproduce every original choice, selection and spend',()=>{
  for(let i=0;i<16;i++){
    const s=scenario(profile('development',i),'missing'),r=score(s);
    for(const m of limits){
      assert.equal(r.methods[m].result,r.methods.reference.result);
      assert.equal(r.methods[m].selection,r.methods.reference.selection);
      assert.equal(r.methods[m].good,r.methods.reference.good);
    }
  }
});
