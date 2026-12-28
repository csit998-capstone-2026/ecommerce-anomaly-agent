import assert from 'node:assert/strict';
import test from 'node:test';
import {buckets,include,finalize,verifyCounts,pool,seal,conclude} from '../scripts/retail/plan.ts';
import {choose,gradeGrid} from '../scripts/retail/grade.ts';
const period=(n:number)=>Array(14).fill(n);
const data=(base=12,low=8,post=14,later=13)=>[...period(base),...period(low),...period(post),...period(later)];
const store='TX_2';
const param={weight:50,threshold:90};
function fill(){
  const cell=buckets(0,store);
  const ids=['g','b','a','d','f','e','c'];
  for(const sku of ids){
    const row=data(12,8,sku==='b'?0:13,sku==='b'?0:12);
    if(sku==='b'){row[28]=110;row[35]=110}
    include(cell,sku,row);
  }
  include(cell,'thin',data(1,0));include(cell,'tiny',data(0,3));include(cell,'normal',data(7,8));
  return cell;
}
test('W13/W14: groups partition store-period and sample names are selected before seeing future outcomes',()=>{
  const c=fill(),r=finalize(c,param);
  assert.equal(r.checked,10);assert.equal(r.zero,1);assert.equal(r.ordinary,1);
  assert.equal(r.main.population.n,8);
  assert.equal(r.sparse.population.n,0);
  assert.equal(r.main.methods.steady.n,7);
  assert.deepEqual(c.samples.main.map(s=>s.sku),['a','b','c','d','e']);
  assert.equal(c.samples.main[0].seen.length,42);
  assert.equal(c.samples.main[0].seen.at(-1),13);
  assert.ok(!('outcome'in c.samples.main[0]));
  const x=buckets(1,store);
  for(const sku of ['z','y','x','v','w','u']){
    const day=data(0,0);day[1]=9;include(x,sku,day);
  }
  assert.deepEqual(x.samples.sparse.map(s=>s.sku),['u','v','w','x','y']);
  assert.equal(finalize(x,param).sparse.population.n,6);
  assert.throws(()=>include(x,'x',data()));assert.throws(()=>include(x,'new',data().slice(0,42)));
});
test('W17/W19: each store comparison can be recomputed; frozen development choices exclude sparse data',()=>{
  const a=fill(),grid=gradeGrid(a.main);
  const config=choose(grid),cell=finalize(a,config);
  verifyCounts(cell.main);
  const v=pool([cell],'main');
  assert.deepEqual(v.overall,cell.main);
  assert.equal(v.both.base.stores,1);
  const alt=structuredClone(cell.main);
  alt.methods.steady.n++;
  assert.throws(()=>verifyCounts(alt));
  for(const step of [(v:any)=>v.population.total++,(v:any)=>v.methods.weakest.n--,(v:any)=>v.statuses.steady.both++,
    (v:any)=>v.pairs.weight++,(v:any)=>v.methods.none.total++,(v:any)=>v.extra='raw']){
    const bad=structuredClone(cell.main);step(bad);assert.throws(()=>verifyCounts(bad));
  }
  assert.equal(seal([cell]),seal(structuredClone([cell])));
  assert.notEqual(seal([cell]),seal([{...cell,checked:99}]));
  assert.throws(()=>conclude('confirmation',[cell],null));
});
