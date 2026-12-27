import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compareOrder,policySet,salesOrder} from '../scripts/stock-order/compare.ts';

test('I09 one optimal policy per state, uniform skip rule and independent answer check',()=>{
  const table=Array.from({length:8},(_,i)=>i&4?(i&1?'a':'b'):(i&2?'c':'d'));
  const fixed=[0,1,2],reverse=[2,1,0];
  const policies=compareOrder(table,fixed,reverse);
  assert.deepEqual(Object.keys(policies),policySet);
  assert.deepEqual(policies.adaptive.steps,Array.from({length:8},(_,n)=>n<4?'21':'20'));
  assert.equal(policies.fixed.sum,16);assert.equal(policies.adaptive.sum,16);
  assert.equal(policies.plan.sum,24);assert.equal(policies.reverse.sum,16);
  assert.equal(policies.gap.sum,16);
  for(const row of Object.values(policies))for(const [i,path] of row.steps.entries()){
    const flags=[...path].reduce((x,k)=>x|1<<Number(k),0);
    assert.equal(new Set(path).size,path.length);
    for(let n=0;n<8;n++)if((n&flags)===(i&flags))assert.equal(table[n],table[i]);
  }
});
test('I09 reversal and sales priority do not peek at true inventories',()=>{
  const r={diagnosisCase:{baselineWindow:{start:'2025-05-05',end:'2025-05-18'}},
    observations:[['05',2],['12',4],['06',1],['13',20],['19',0],['20',4]].map(([d,value])=>
      ({metric:'units_sold',observedDate:'2025-05-'+d,value,status:'ok',sourceUpdatedAt:'2025-06-01T22:00:00Z'}))};
  const dates=['2025-05-19','2025-05-20'];
  assert.deepEqual(salesOrder(r,dates),[1,0]);
  assert.deepEqual(salesOrder({...r,observations:[...r.observations,...r.observations]},dates),[1,0]);
  const first=compareOrder(['n','x','x','x'],[1,0],[1,0]);
  assert.deepEqual(first.plan.steps,['10','10','1','1']);
  assert.deepEqual(first.reverse.steps,['01','0','01','0']);
  assert.deepEqual(first.fixed.steps,['01','0','01','0']);
  for(const bad of [[1,1],[0],[0,2],[0,.5]])assert.throws(()=>compareOrder(['a','x','a','x'],bad,[1,0]));
});
test('I09 even parity needs every day, same action needs no lookup, conditional search never loses on uniform sum',()=>{
  const f=Array.from({length:16},(_,i)=>String([...i.toString(2)].filter(x=>x==='1').length%2));
  const order=[0,1,2,3];
  for(const x of Object.values(compareOrder(f,order,order))){
    assert.equal(x.sum,64);assert.equal(x.worst,4);
  }
  for(const x of Object.values(compareOrder(f.map(()=>'a'),order,order))){
    assert.equal(x.sum,0);assert.equal(x.worst,0);assert.ok(x.steps.every(v=>v===''));
  }
  for(let seed=1;seed<=24;seed++){
    const table=f.map((_,m)=>String(Math.floor(Math.sin(7*m+seed)*3141)%3));
    const choices=compareOrder(table,order,order);
    for(const x of Object.values(choices))assert.ok(choices.adaptive.sum<=x.sum);
  }
});
