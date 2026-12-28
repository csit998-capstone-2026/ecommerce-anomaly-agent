import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stockTree} from '../scripts/stock-order/tree.js';

// An independent (uncached) scan over complete worlds grouped by calendar day.
type Score={sum:number;worst:number;next:number};
function exhaust(rows:{answer:string;days:boolean[]}[],candidates:number[]):Score{
  if(rows.every(x=>x.answer===rows[0]!.answer))return {sum:0,worst:0,next:-1};
  let best:Score={sum:Infinity,worst:Infinity,next:-1};
  for(const d of candidates){
    const later=candidates.filter(k=>k!==d);
    const [a,b]=[false,true].map(v=>exhaust(rows.filter(x=>x.days[d]===v),later));
    const sum=rows.length+a!.sum+b!.sum,worst=1+Math.max(a!.worst,b!.worst);
    if(sum<best.sum||sum===best.sum&&worst<best.worst)best={sum,worst,next:d};
  }
  return best;
}
test('I06 compare every state of all three-day Boolean functions with full decision tree search',()=>{
  for(let f=0;f<256;f++){
    const values=Array.from({length:8},(_,i)=>f&(1<<i)?'out':'defer');
    const worlds=values.map((answer,w)=>({answer,days:[0,1,2].map(k=>Boolean(w&(1<<k)))}));
    const at=stockTree(values);
    for(let z=0;z<8;z++)for(let p=0;p<8;p++)if(!(z&p)){
      const remaining=[0,1,2].filter(k=>!((z|p)&(1<<k)));
      const rows=worlds.filter((_,n)=>(n&z)===z&&!(n&p));
      const {sum,worst,next,size,actions,options}=at(z,p);
      assert.deepEqual({sum,worst,next},exhaust(rows,remaining));
      assert.deepEqual(actions,[...new Set(rows.map(x=>x.answer))].sort());
      assert.equal(size,rows.length);
      assert.equal(next<0,actions.length===1);
      if(next>=0)assert.ok(options.some((o:any)=>o.day===next&&o.pairs>0&&o.sum===sum&&o.worst===worst));
    }
  }
});
test('I06 conditional questions can fork in different directions even though every path needs two checks',()=>{
  const tree=stockTree(Array.from({length:8},(_,n)=>n&4?(n&1?'none':'stock'):(n&2?'upstream':'other')));
  assert.deepEqual([tree().next,tree(4).next,tree(0,4).next],[2,0,1]);
  assert.equal(tree().sum,16);assert.equal(tree().worst,2);
  assert.deepEqual(tree(5).actions,['none']);
  assert.deepEqual(tree(0,6).actions,['other']);
  assert.equal(tree().next,2);
});
test('I06 zero immediate information gain is not terminal, irrelevant dates are never selected',()=>{
  const state=stockTree(['a','b','b','a','a','b','b','a'])();
  assert.equal(state.next,0);
  assert.equal(state.sum,16);
  assert.ok(state.options.every((x:any)=>x.gain===0));
  assert.equal(state.options.find((x:any)=>x.day===2)?.pairs,0);
  const full=stockTree(Array.from({length:64},(_,i)=>String(i)))();
  assert.equal(full.sum,384);assert.equal(full.worst,6);assert.equal(full.next,0);
});
test('I06 reject malformed or excessive tables and inconsistent states, no shared mutable results',()=>{
  for(const bad of [[],['a'],['a','b','c'],Array(128).fill('x'),new Array(4),['','b'],null,[2,'a']])
    assert.throws(()=>stockTree(bad));
  const table=['a','b','a','a'],tree=stockTree(table);
  table[0]='mixed';
  for(const args of [[0,-1],[3,1],[4,0],[2**33,0],[NaN,0],[0,.5],['1',0],[null,2]])assert.throws(()=>tree(...args));
  assert.deepEqual(tree(0,3).actions,['a']);
  assert.throws(()=>tree().actions.pop());
  assert.throws(()=>tree().options[0].worst++);
});
