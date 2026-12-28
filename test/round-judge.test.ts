import test from 'node:test';
import assert from 'node:assert/strict';
import * as csv from '../web/daily-csv.js';
import {scanStore} from '../scripts/rounds/screen.js';
import {conditions,storeWeek} from '../scripts/rounds/simulate.ts';
import {orderProducts,paired,totals,comparePicks,choose,adopt,record,methods,controls} from '../scripts/rounds/judge.ts';

const product=(skuId:string,daily:number[],before=700)=>{
  const delta=daily.reduce((a,b)=>a+b,0);
  const minimum=delta-Math.max(...daily);
  return {skuId,daily,before,after:before-delta,delta,minimum,support:minimum===0?6:7};
};
const pool=[product('A',[99,0,0,0,0,0,0]),product('B',[13,13,13,13,13,13,13]),
  product('C',[0,0,0,0,26,27,27],140)];
const truth=[{skuId:'A',expected:0},{skuId:'B',expected:88.23},{skuId:'C',expected:28},{skuId:'D',expected:2}];
test('S17–S18: predeclared methods never see future labels or excluded products',()=>{
  const order=orderProducts(pool);
  assert.equal(methods.length,9);
  assert.equal(controls.length,7);
  for(const k of [...controls,'stable'] as const){
    assert.deepEqual(order[k],[...order[k]].filter(id=>id!=='D'));
    assert.equal(new Set(order[k]).size,3);
    assert.deepEqual(order[k],orderProducts([...pool].reverse())[k]);
  }
  assert.equal(order.volume[0],'A');assert.equal(order.ratio[0],'C');
  assert.equal(order.recent[0],'C');assert.equal(order.trimmed[0],'B');
  assert.equal(order.median[0],'B');assert.equal(order.minimum[0],'B');
  assert.equal(order.stable[0],'B');assert.equal(order.votes[0],'B');
  const result=comparePicks(pool,truth);
  assert.deepEqual(result.picks.volume,['A','B','C']);
  assert.deepEqual(result.picks.upper,['B','C','A']);
  assert.equal(result.all,1182300000);assert.equal(result.excluded,20000000);
  assert.deepEqual(result.byK[1].volume,{n:1,covered:0,observed:99,active:0,shared:1});
  assert.deepEqual(result.byK[3].upper,{n:3,covered:1162300000,observed:270,active:2,shared:3});
  assert.deepEqual(result.byK[5].volume,result.byK[3].volume);
  const flipped=comparePicks(pool,truth.map((p,i)=>({...p,expected:i===0?100:0})));
  assert.equal(flipped.picks.upper[0],'A');
  for(const k of [...controls,'stable'] as const)assert.deepEqual(flipped.picks[k],result.picks[k]);
  const empty=comparePicks([],truth);
  assert.equal(empty.all,empty.excluded);
  assert.deepEqual(empty.byK[3].upper,{n:0,covered:0,observed:0,active:0,shared:0});
  assert.throws(()=>comparePicks(pool,truth.slice(1)));
  assert.throws(()=>comparePicks(pool,truth.concat(truth[1]!)));
});
test('S19: strata, pair order and selection ties resolved once on development only',()=>{
  const x=comparePicks(pool,truth),y=comparePicks(pool,truth.map(s=>({...s,expected:0})));
  const rows=[x,y,x,y,y,x,y,x];
  const t=totals(rows,1);
  assert.equal(t.n,8);assert.equal(t.scores.stable.n,8);
  assert.equal(choose(t),'minimum');
  assert.equal(choose(totals([y],1)),'volume');
  assert.equal(t.scores.stable.covered,4*882300000);
  assert.equal(t.scores.volume.observed,8*99);
  const ci=paired(rows,'volume',1);
  assert.deepEqual(ci,paired(rows,'volume',1));assert.equal(ci.gain,44.115);
  assert.ok(ci.interval[0]>=0&&ci.interval[1]<=88.23);
  assert.equal(ci.better,4);assert.equal(ci.worse,0);assert.equal(ci.tied,4);
  assert.throws(()=>paired(rows.slice(1),'volume',1));
  const pattern=paired([x,x,x,x,y,y,y,y],'minimum',1);
  assert.deepEqual(pattern.interval,[0,0]);
  const stratified=paired([x,y,x,y,x,y,x,y],'volume',1);
  assert.deepEqual(stratified.interval,[44.115,44.115]);
});
test('S20: acceptance requires both controls, period coverage, both intervals and all stress checks',()=>{
  const base={covered:100,observed:100};
  const scores={stable:{covered:104,observed:90},volume:base,recent:base};
  const check=(patch:any={})=>adopt({development:scores,confirmation:scores,fixed:'recent',
    intervals:[[.2,3],[1,2]],pressure:Array.from({length:4},()=>({volume:base,stable:{covered:90}})),...patch});
  assert.equal(check(),true);
  for(const field of ['development','confirmation']){
    assert.equal(check({[field]:{...scores,stable:{covered:104,observed:89}}}),false);
    assert.equal(check({[field]:{...scores,recent:{covered:104}}}),false);
  }
  assert.equal(check({intervals:[[0,1],[2,3]]}),false);
  assert.equal(check({pressure:Array(4).fill({volume:base,stable:{covered:89}})}),false);
  assert.equal(check({pressure:[]}),false);
});
test('S21–S22: per-store results respect actual CSV eligibility, row permutation and all bounds',()=>{
  const sim=storeWeek('development',8);
  for(const key of conditions){
    const current=sim[key],r=record(8,key,current),s=scanStore(current.text,csv);
    assert.equal(r.store,8);assert.equal(r.scenario,key);assert.equal(r.hash.length,64);
    assert.equal(r.count,s.candidates.length);
    const [head,...lines]=current.text.trimEnd().split('\n');
    const reversed=record(8,key,{truth:current.truth,text:[head,...lines.reverse()].join('\n')+'\n'});
    assert.deepEqual(r.picks,reversed.picks);assert.notEqual(r.hash,reversed.hash);
    for(const k of [1,3,5] as const){
      const values=r.byK[k];
      for(const method of methods){
        const c=values[method];
        assert.equal(c.n,Math.min(k,r.count));
        assert.ok(c.covered<=values.upper.covered&&c.covered<=r.all-r.excluded);
        assert.ok(c.observed<=values.volume.observed&&c.shared<=c.n);
      }
    }
  }
});
