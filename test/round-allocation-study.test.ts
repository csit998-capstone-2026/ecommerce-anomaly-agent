import test from 'node:test';
import assert from 'node:assert/strict';
import * as csv from '../web/daily-csv.js';
import {readFile} from 'node:fs/promises';
import {scanStore} from '../scripts/rounds/screen.js';
import {fixtures,calendar,regimes} from '../scripts/rounds/fixtures.ts';
import {proposals,score,methods,comparePairs,gate} from '../scripts/rounds/allocation-eval.ts';

const row=(skuId:string,delta:number,keep:number)=>({skuId,before:delta,after:0,delta,
  daily:[delta-keep,keep,0,0,0,0,0],minimum:keep,support:6});
test('S85: best improving one-swap reaches a feasible local solution that a joint change improves',()=>{
  const pool=[row('A',100,20),row('B',95,5),row('C',91,24),row('D',90,23),row('E',76,25)];
  const v=proposals(pool,[2],[90])[0]!;
  assert.equal(v.required,176);assert.equal(v.enumerated,10);assert.equal(v.exact,true);
  assert.deepEqual(v.choices.volume,['A','B']);assert.deepEqual(v.choices.swap,['A','E']);
  assert.deepEqual(v.choices.residual,['C','E']);assert.deepEqual(v.choices.fallback,['A','B']);
  assert.deepEqual(v.choices.plan,['C','D']);
  assert.deepEqual(proposals([...pool].reverse(),[2],[90]),[v]);
  const a=new Map(pool.map((p,i)=>[p.skuId,{lost:i,net:p.delta-2*i}]));
  const first=score(v,pool,a);
  assert.deepEqual(first.plan,{units:181,remaining:47,lost:5,net:171,meets:1});
  assert.equal(first.residual.meets,0);assert.equal(first.swap.remaining,45);
  const ids=structuredClone(v.choices);
  a.set('C',{lost:1000,net:-11});
  assert.equal(score(v,pool,a).plan.lost,1003);assert.deepEqual(v.choices,ids);
  a.delete('A');assert.throws(()=>score(v,pool,a));
  assert.throws(()=>score({...v,choices:{...v.choices,plan:v.choices.residual}},pool,new Map(pool.map(p=>[p.skuId,{lost:1,net:1}]))));
});
test('S89–90: empty and undersubscribed stores stay in the denominator; stable tie and signed loss',()=>{
  for(const pool of [[],[row('A',100,1),row('B',90,2)]])for(const proposal of proposals(pool,[5],[80,90,95,100])){
    assert.equal(proposal.enumerated,1);assert.equal(proposal.exact,true);
    for(const m of methods)assert.deepEqual(proposal.choices[m],pool.map(r=>r.skuId));
    assert.equal(score(proposal,pool,new Map(pool.map(r=>[r.skuId,{lost:1,net:-1}]))).volume.net,0-pool.length);
  }
  const v=proposals([row('B',100,8),row('A',100,8),row('C',100,7)],[1],[100])[0]!;
  assert.deepEqual(v.choices.plan,['A']);assert.deepEqual(v.choices.swap,['A']);
});
test('S87–89: only the observed fortnight is visible; paired future shifts cannot alter a selection',()=>{
  assert.throws(()=>fixtures('development',40));assert.throws(()=>fixtures('confirmation',-1));
  const a=fixtures('development',0);
  assert.deepEqual(a,fixtures('development',0));
  assert.notDeepEqual(a,fixtures('confirmation',0));
  assert.deepEqual(Object.keys(a),regimes);
  assert.equal(a.mixed.text,a.sudden.text);assert.equal(a.mixed.text,a.returned.text);
  assert.notDeepEqual(a.mixed.truth,a.sudden.truth);
  for(const key of regimes){
    const {truth,text}=a[key],scan=scanStore(text,csv);
    assert.equal(scan.total,24);assert.equal(scan.comparable,24);assert.equal(truth.size,24);
    assert.equal(text.trim().split('\n').length,337);
    assert.equal(text.split('\n')[0],'date,store_id,sku_id,units_sold');
    assert.ok([...truth.values()].every(t=>t.lost>=0&&Number.isSafeInteger(t.lost)&&Number.isSafeInteger(t.net)));
    const tables=proposals(scan.candidates);
    assert.equal(tables.length,12);
    for(const v of tables){
      const s=score(v,scan.candidates,truth);
      assert.equal(s.plan.meets,1);assert.ok(s.plan.remaining>=s.swap.remaining);
    }
  }
});
test('S91–92: stratum pairing is by whole store, gate rejects tiny ties, fallback and harmful stress',()=>{
  const scores=Array.from({length:12},(_,i)=>i%4+1);
  const zero=comparePairs(scores,scores);
  assert.equal(zero.tie,12);assert.equal(zero.mean,0);assert.equal(zero.high,0);
  const paired=comparePairs(scores,scores.map(x=>x-1));assert.equal(paired.win,12);
  assert.equal(paired.low,1);assert.equal(paired.high,1);
  assert.throws(()=>comparePairs(scores.slice(2),scores));
  assert.equal(gate([paired,paired,paired],[paired,paired,paired],[.9],0),true);
  assert.equal(gate([paired,paired,paired],[paired,zero,paired],[.9],0),false);
  assert.equal(gate([paired,paired,paired],[paired,paired,paired],[.89],0),false);
  assert.equal(gate([paired,paired,paired],[paired,paired,paired],[.9],1),false);
});
test('S94: real commerce calendar is unsuitable for complete pairs, never manufacture a Saturday',async()=>{
  const windows=calendar(await readFile('data/uci-replay/daily.csv','utf8'));
  assert.equal(windows.length,4);assert.equal(windows[0]?.start,'2011-09-05');
  assert.equal(windows.at(-1)?.end,'2011-10-30');
  for(const w of windows){
    assert.equal(w.comparable,0);assert.equal(w.missing.length,2);
    assert.ok(w.missing.every(day=>new Date(day).getUTCDay()===6));
    assert.ok(w.present<=60&&w.present>0);
  }
});
