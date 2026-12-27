import test from 'node:test';
import assert from 'node:assert/strict';
import {choose,classify,calculate,score,exactPairs,summary,formula,gradeGrid,gate,
  comparisons,type Example} from '../scripts/retail/grade.ts';
import type {Signal} from '../scripts/retail/case.ts';

const signal=(sku:string,state:Signal['state'],B=100,X=50,Y=50,median=true):Signal=>({sku,B,X,Y,state,median});
const table:Example[]=[
  {signal:signal('AA','steady',100,50,50),outcome:{both:true,total:true}},
  {signal:signal('AB','fragile',120,61,55,false),outcome:{both:false,total:false}},
  {signal:signal('AC','limited',100,50,50),outcome:{both:false,total:true}},
  {signal:signal('AD','relapse',100,60,45),outcome:{both:false,total:false}},
  {signal:signal('AE','later',100,30,60),outcome:{both:true,total:true}},
  {signal:signal('AF','below',100,40,42,false),outcome:{both:true,total:true}},
];
const param={weight:50,threshold:90};
test('W15: separation of positive signals, thin denominators and future outcomes',()=>{
  const a=score(table,param);
  assert.deepEqual(a.population,{n:6,both:3,total:4});
  assert.deepEqual(a.methods.both,{n:3,both:1,total:2});
  assert.deepEqual(a.methods.total,{n:4,both:1,total:2});
  assert.deepEqual(a.methods.latest,{n:4,both:2,total:3});
  assert.deepEqual(a.methods.steady,{n:1,both:1,total:1});
  assert.deepEqual(a.methods.weighted,a.methods.total);
  assert.deepEqual(a.methods.median,{n:4,both:2,total:3});
  assert.deepEqual(a.methods.all,a.population);assert.equal(a.methods.none.n,0);
  const changed=table.map(x=>({...x,outcome:{both:false,total:false}}));
  const flipped=score(changed,param);
  for(const method of comparisons)assert.equal(flipped.methods[method].n,a.methods[method].n);
  assert.deepEqual(score([...table].reverse(),param),a);
  assert.throws(()=>score([...table,table[0]!],param));
  assert.throws(()=>classify([...table.map(x=>x.signal),signal('AA','steady')],param));
  assert.throws(()=>score([{...table[0]!,outcome:{both:true,total:false}}],param));
});
test('W16: strict integer ties and equal budgets, no future available to selection',()=>{
  const items=[signal('Z','steady',200,100,100),signal('B','fragile',100,52,62),signal('A','fragile',100,62,52),
    signal('X','fragile',100,47,100),signal('Y','later',100,45,140)];
  const r=classify(items,param);
  assert.deepEqual([...r.weakest],['A']);assert.deepEqual([...r.pooled],['X']);
  assert.deepEqual([...r.steady],['Z']);assert.equal(r.both.size,4);
  assert.equal(classify(items.slice(1),param).weakest.size,0);
  assert.equal(classify(items.slice(1),param).pooled.size,0);
  assert.equal(classify([],param).weighted.size,0);
  for(const weight of [0,25,50,75,100])assert.equal(classify([signal('U','below',100,45,45)],{weight,threshold:90}).weighted.size,0);
});
test('W16: match only exact base and both totals within a cell. Weight each stratum by the smaller count',()=>{
  const p=exactPairs(table);
  assert.deepEqual(p,{groups:1,weight:1,steady:1,other:1,both:1,total:0});
  assert.deepEqual(exactPairs(table.slice(1)),{groups:0,weight:0,steady:0,other:0,both:0,total:0});
  const set=[...table,{signal:signal('AG','fragile'),outcome:{both:true,total:true}},
    {signal:signal('AH','fragile'),outcome:{both:false,total:false}}];
  const q=exactPairs(set);assert.equal(q.weight,1);assert.ok(Math.abs(q.both-2/3)<1e-8);
  assert.ok(Math.abs(q.total-1/3)<1e-8);
});
test('W15/W17: report zero denominators and freeze the development grid using the primary outcome only',()=>{
  const grid=gradeGrid(table);assert.equal(grid.length,55);
  assert.deepEqual(choose(gradeGrid([])),param);
  const changed=structuredClone(table);changed[2]!.outcome.total=false;
  assert.deepEqual(choose(gradeGrid(changed)),choose(grid));
  assert.deepEqual(gradeGrid(changed),grid);
  assert.throws(()=>choose(grid.slice(1)));
  const empty=calculate({n:0,both:0,total:0},{n:0,both:0,total:0},'both');
  assert.equal(empty.precision,null);assert.equal(empty.recall,null);assert.equal(empty.f1,null);
  const v=summary([score(table,param),score(table,param)]);
  assert.deepEqual(v.population,{n:12,both:6,total:8});
  assert.deepEqual(v.methods.steady,{n:2,both:2,total:2});
  const m=calculate(v.methods.both,v.population,'both');
  assert.equal(m.precision,1/3);assert.equal(m.recall,1/3);assert.equal(m.falsePositive,4);assert.equal(m.missed,4);
});
test('W18: strong claims require retained positives and strict wins over both equal-size alternatives',()=>{
  const totals=(d:number,retention:number)=>({improvement:d,retention,slots:5,stores:8});
  const tied={improvement:0.02,positive:20,usable:40};
  const win={...tied,positive:21};
  assert.deepEqual(gate(totals(.05,.5),win,win),{stricter:true,extra:true});
  assert.deepEqual(gate(totals(.05,.5),win,tied),{stricter:true,extra:false});
  for(const v of [totals(.049,.6),totals(.06,.49),{...totals(.05,.5),stores:7},{...totals(.08,.7),slots:4}]){
    assert.deepEqual(gate(v,win,win),{stricter:false,extra:false});
  }
  const cells=Array.from({length:60},(_,n)=>({shop:n%10,slot:2+Math.floor(n/10),data:score(table,param)}));
  const f=formula(cells,'both');
  assert.equal(f.base.slots,6);assert.equal(f.base.stores,10);
  assert.equal(f.weakest.positive,0);assert.equal(f.weakest.usable,60);
  assert.equal(f.pooled.positive,0);
  assert.equal(f.base.retention,1);
});
