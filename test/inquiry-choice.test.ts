import {test} from 'node:test';
import assert from 'node:assert/strict';
import {selectNote,shortNote,type Fact} from '../src/algorithms/evidence-selection.ts';

function row(id:string,slot:number,cost:number,utility=1):Fact{
  return {id,slot,cost,utility};
}
const example=[row('a',0,8,60),row('b',0,2,10),row('c',1,3,20),row('d',2,4,50),row('e',3,4,30)];

test('an expensive old reference can cost both sides and must remain visible in the audit',()=>{
  assert.deepEqual(selectNote(example,8,['a']),{ids:['a'],tokens:8,extra:4});
  assert.deepEqual(selectNote(example,8,[]),{ids:['c','e'],tokens:7,extra:0});
  assert.deepEqual(selectNote(example,12,['a']),{ids:['a','e'],tokens:12,extra:0});
  assert.deepEqual(selectNote(example,13,[]),{ids:['b','c','d','e'],tokens:13,extra:0});
  assert.deepEqual(shortNote(example,8),['b','e']);
  assert.deepEqual(selectNote(example,0,[]),{ids:[],tokens:0,extra:6});
  assert.deepEqual(selectNote([example[2]!],12,[]),{ids:['c'],tokens:3,extra:null});
  assert.deepEqual(selectNote([],0,[]),{ids:[],tokens:0,extra:null});
});

test('bad allocations cannot silently drop locks, invent slots or inflate a budget',()=>{
  for(const pins of [['a','b'],['z'],['b','b'],['a','e']])assert.throws(()=>selectNote(example,10,pins));
  for(const budget of [-1,NaN,.5,1025])assert.throws(()=>selectNote(example,budget,[]));
  for(const bad of [row('f',4,2),row('',1,3),row('a',3,1),row('f',0,0),
    row('f',2,Number.MAX_SAFE_INTEGER),row('f',1,4,NaN),row('f',1,2,-1),row('f',1,3,10001)])
    assert.throws(()=>selectNote([...example,bad],30,[]));
  assert.throws(()=>selectNote(Array.from({length:33},(_,i)=>row('v'+i,0,2)),5,[]));
});

// Independent enumeration sees raw slots, never the optimizer's mask, trace or comparator.
function oracle(items:Fact[],limit:number,fixed:string[]){
  const choices:{ids:string[],tokens:number,values:number[]}[]=[];
  let floor=Infinity;
  for(let i=0;i<2**items.length;i++){
    const picked=items.filter((_,j)=>i>>j&1);
    const slots=new Set(picked.map(x=>x.slot));
    if(slots.size!==picked.length||fixed.some(id=>!picked.some(x=>x.id===id)))continue;
    const subjects=new Set(picked.map(x=>Math.floor(x.slot/2))).size;
    const mixed=[0,2].filter(x=>slots.has(x)&&slots.has(x+1)).length;
    const against=picked.filter(x=>x.slot%2===1).length;
    const quality=picked.reduce((s,x)=>s+x.utility,0),tokens=picked.reduce((s,x)=>s+x.cost,0);
    if(subjects===2)floor=Math.min(floor,tokens);
    if(tokens<=limit)choices.push({ids:picked.map(x=>x.id).sort(),tokens,values:[subjects,mixed,against,quality,-tokens]});
  }
  choices.sort((a,b)=>{
    for(let i=0;i<a.values.length;i++)if(a.values[i]!==b.values[i])return b.values[i]!-a.values[i]!;
    return a.ids.join(' ').localeCompare(b.ids.join(' '),'en');
  });
  const {ids,tokens}=choices[0]!;
  return {ids,tokens,extra:floor<Infinity?Math.max(0,floor-limit):null};
}

test('including ties and gaps, 720 small packets agree with exhaustive choices and minimum extra cost',()=>{
  const items=(n:number)=>Array.from({length:4+n%4},(_,i)=>
    row(String.fromCharCode(97+i),(n*i+Math.floor(n/4)+i)%4,1+(7*i+3*n)%8,(i*n+2*i)%5));
  let checked=0;
  for(let n=0;n<40;n++){
    const facts=Object.freeze(items(n).map(x=>Object.freeze(x)));
    for(let limit=0;limit<18;limit++){
      const lock=n%2&&limit>=facts[0]!.cost?[facts[0]!.id]:[];
      const want=oracle([...facts],limit,lock);
      assert.deepEqual(selectNote(facts,limit,lock),want);
      assert.deepEqual(selectNote([...facts].reverse(),limit,lock),want);
      assert.deepEqual(shortNote(facts,limit),shortNote([...facts].reverse(),limit));
      checked++;
    }
  }
  assert.equal(checked,720);
});
