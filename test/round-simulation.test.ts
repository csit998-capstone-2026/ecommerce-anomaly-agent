import test from 'node:test';
import assert from 'node:assert/strict';
import * as csv from '../web/daily-csv.js';
import {scanStore} from '../scripts/rounds/screen.js';
import {batches,conditions,causes,storeWeek,strata} from '../scripts/rounds/simulate.ts';

test('S13–S16: same 36 products and hidden mechanism per store, equal strata and fixed case counts',()=>{
  assert.deepEqual(batches,{development:{n:48,seed:271298},confirmation:{n:240,seed:281298}});
  assert.equal(conditions.length,5);assert.equal(causes.length,6);
  for(const key of ['development','confirmation'] as const){
    const cells=new Map();
    for(let i=0;i<batches[key].n;i++){
      const stratum=strata(i);cells.set(stratum,(cells.get(stratum)??0)+1);
    }
    assert.deepEqual([...cells.values()],Array(4).fill(batches[key].n/4));
    assert.throws(()=>storeWeek(key,-1));assert.throws(()=>storeWeek(key,batches[key].n));
  }
  const demo=storeWeek('development',0);
  assert.deepEqual(demo,storeWeek('development',0));
  assert.notEqual(demo.mix.text,storeWeek('confirmation',0).mix.text);
  for(const condition of conditions){
    const q=demo[condition];
    assert.equal(q.truth.length,36);
    const counts=causes.map(c=>q.truth.filter(x=>x.cause===c).length).sort((a,b)=>b-a);
    assert.deepEqual(counts,condition==='mix'||condition==='common'?Array(6).fill(6):[21,3,3,3,3,3]);
    assert.equal(new Set(q.truth.map(t=>t.skuId)).size,36);
    assert.deepEqual(q.truth.map(t=>t.skuId),demo.mix.truth.map(t=>t.skuId));
    for(const [j,item] of q.truth.entries()){
      assert.ok(item.mean>=10&&item.mean<=480);
      assert.equal(item.mean,demo.mix.truth[j]!.mean);
      assert.equal(item.loss,demo.mix.truth[j]!.loss);
      assert.deepEqual(item.week,demo.mix.truth[j]!.week);
      assert.ok(item.loss>0&&item.loss<1);
      assert.equal(item.week.length,7);
      const target=(item.cause==='late'||item.cause==='persistent')?
        item.week.reduce((p,m)=>p+m,0)*item.mean*item.loss:0;
      assert.equal(item.expected,target);
    }
    const loaded=scanStore(q.text,csv);
    assert.equal(loaded.comparable,36);
    assert.equal(loaded.total,36);
    assert.deepEqual(loaded.missing,[]);
    assert.doesNotMatch(q.text,/true|false|seed|impact|cause|loss|persistent|spike|expected|recent|common/);
  }
});
test('S15: pressure conditions preserve potential counts whenever a mechanism is the same',()=>{
  const data=storeWeek('development',7);
  for(const name of conditions){
    const {truth}=data[name];
    for(const [i,t] of truth.entries()){
      const orig=data.mix.truth[i]!;
      assert.deepEqual(t.beforeBase,orig.beforeBase);assert.deepEqual(t.afterBase,orig.afterBase);
      assert.ok(t.before.every(Number.isSafeInteger)&&t.after.every(Number.isSafeInteger));
      if(name==='common'){
        assert.deepEqual(t.before,orig.before);assert.equal(t.cause,orig.cause);
        assert.ok(t.after.filter((n,j)=>n!==orig.after[j]).length<=1);
        continue;
      }
      if(t.cause===orig.cause){assert.deepEqual(t.after,orig.after);assert.deepEqual(t.before,orig.before)}
      if(t.cause!=='spike')assert.deepEqual(t.before,t.beforeBase);
      else assert.equal(t.before.filter((n,j)=>n>t.beforeBase[j]!).length,1);
      const changes=t.after.filter((n,j)=>n<t.afterBase[j]!).length;
      if(t.cause==='normal'||t.cause==='spike')assert.equal(changes,0);
      if(t.cause==='one')assert.equal(changes,1);
      if(t.cause==='late')assert.ok(changes===1||changes===2);
      if(t.cause==='recovered')assert.deepEqual(t.after.slice(4),t.afterBase.slice(4));
      if(t.cause==='persistent')assert.equal(changes,7);
    }
  }
});
