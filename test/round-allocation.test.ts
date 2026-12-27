import test from 'node:test';
import assert from 'node:assert/strict';
import * as csv from '../web/daily-csv.js';
import {practiceRound} from '../scripts/rounds/practice.js';
import {scanStore} from '../scripts/rounds/screen.js';
import {allocateRound} from '../scripts/rounds/allocation.js';

function item(skuId:string,delta:number,residual:number){
  const daily=[delta-residual,residual,0,0,0,0,0];
  return {skuId,before:delta-Math.min(0,residual),after:Math.max(0,-residual),delta,daily};
}
const demo=scanStore(practiceRound().text,csv).candidates;
test('S73–75: use the gap of the best equally sized set, not total store units',()=>{
  const a=allocateRound(demo,2,90);
  assert.equal(a.best,260n);assert.equal(a.required,234n);
  assert.equal(a.covered,238n);assert.equal(a.residual,154n);
  assert.equal(a.baseResidual,70n);assert.equal(a.exact,true);
  assert.deepEqual(a.ids,['餐盘-03','保温壶-02']);
  assert.equal(allocateRound(demo,2,95).covered,260n);
  assert.equal(allocateRound(demo,3,90).covered,358n);
  assert.equal(allocateRound(demo,3,80).covered,294n);
  assert.equal(allocateRound(demo,3,80).residual,202n);
  assert.deepEqual(allocateRound([...demo].reverse(),2,90),a);
});
test('S77–79: percentage ceiling, losses below zero, same coverage with different day profiles and stable ties',()=>{
  const rows=[item('A',101,-5),item('B',90,45),item('C',91,1),item('D',91,3),item('E',91,3)];
  assert.equal(allocateRound(rows,1,90).required,91n);
  assert.deepEqual(allocateRound(rows,1,90).ids,['D']);
  assert.equal(allocateRound(rows,1,100).residual,-5n);
  assert.deepEqual(allocateRound(rows.slice(1),1,100).ids,['D']);
  assert.deepEqual(allocateRound([item('A',105,4),item('B',98,4)],1,90).ids,['A']);
  const huge=Number.MAX_SAFE_INTEGER;
  const great=allocateRound([item('A',huge,1),item('B',huge-2,2),item('C',huge-4,3)],2,95);
  assert.equal(great.required,((2n*BigInt(huge)-2n)*95n+99n)/100n);
  assert.equal(great.covered,2n*BigInt(huge)-6n);assert.deepEqual(great.ids,['B','C']);
});
test('S79: exhaustive small-store comparison, signed days and arbitrary incoming order',()=>{
  let x=123;
  function int(limit:number){x=(Math.imul(x,1664525)+1013904223)>>>0;return x%limit}
  for(let n=1;n<=11;n++)for(let b=0;b<5;b++){
    const pool=Array.from({length:n},(_,i)=>{
      const daily=Array.from({length:7},()=>int(8)-2);
      daily[0]!+=Math.max(0,4-daily.reduce((x,y)=>x+y));
      const before=daily.reduce((a,v)=>a+Math.max(0,v),0),delta=daily.reduce((x,y)=>x+y);
      return {skuId:'X'+(n-i),before,after:before-delta,delta,daily};
    });
    const rows=[...pool].sort((a,b)=>b.delta-a.delta||a.before-b.before||(a.skuId<b.skuId?-1:1));
    const sets=Array.from({length:2**n-1},(_,m)=>{
      const labels=rows.map((_,i)=>i).filter(i=>(m+1)&(1<<i));
      const selected=labels.map(i=>rows[i]!);
      const keep=selected.reduce((sum,r)=>sum+Math.min(...r.daily.map((_,i)=>r.daily.filter((_,j)=>i!==j).reduce((v,x)=>v+x))),0);
      return {labels,keep,units:selected.reduce((v,x)=>v+x.delta,0)};
    });
    for(let k=1;k<=Math.min(n,5);k++)for(const pct of [80,90,95,100]){
      const subset=sets.filter(s=>s.labels.length===k),units=Math.max(...subset.map(v=>v.units));
      const ordered=subset.filter(s=>100*s.units>=pct*units).sort((a,b)=>{
        const c=b.keep-a.keep||b.units-a.units;if(c)return c;
        for(let i=0;i<k;i++)if(a.labels[i]!==b.labels[i])return a.labels[i]!-b.labels[i]!;
        return 0;
      });
      const choice=allocateRound(pool,k,pct),best=ordered[0]!;
      assert.equal(choice.exact,true);
      assert.deepEqual(choice.ids,best.labels.map(i=>rows[i]!.skuId));
      assert.equal(choice.covered,BigInt(best.units));assert.equal(choice.residual,BigInt(best.keep));
    }
  }
});
test('S80–81: bounded work returns an explicitly labelled feasible baseline, with exact big integer totals',()=>{
  const rows=Array.from({length:600},(_,i)=>item('x'+i,10000-i,i));
  const run=allocateRound(rows,5,80);
  assert.equal(run.exact,false);assert.equal(run.states,80000);
  assert.equal(run.covered,run.best);assert.equal(run.residual,run.baseResidual);
  assert.deepEqual(run.ids,['x0','x1','x2','x3','x4']);
});
test('S81: fail closed on malformed candidates and invalid user choices, no label leakage',()=>{
  const row=item('A',100,15);
  for(const [n,p] of [[0,90],[2,80],[6,90],[1,89],[1.5,100],[1,NaN]])
    assert.throws(()=>allocateRound([row],n,p));
  const bad=[{},null,{...row,delta:1},{...row,daily:[1]}, {...row,before:-1},{...row,after:2},
    {...row,daily:[100,NaN,0,0,0,0,0]},{...row,daily:new Array(7)},{...row,skuId:''}];
  for(const v of bad)assert.throws(()=>allocateRound([v],1,90));
  assert.throws(()=>allocateRound([row,row],1,100));
  assert.throws(()=>allocateRound(Array(6).fill(0).map((_,i)=>item('X'+i,100,i)),6,80));
  const frozen=Object.freeze({...row,get expected(){throw Error('label read')},get revenue(){throw Error('revenue read')}});
  assert.deepEqual(allocateRound(Object.freeze([frozen]),1,80).ids,['A']);
});
