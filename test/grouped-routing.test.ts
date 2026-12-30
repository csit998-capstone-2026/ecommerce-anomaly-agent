import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planRead} from '../src/algorithms/read-routing.ts';
import {groupPlan,choose,methods,type Offer} from '../src/algorithms/grouped-routing.ts';

const trio:Offer[]=[
  {id:'a',group:'one',cost:1,p:.92},
  {id:'b',group:'one',cost:2,p:.96},
  {id:'c',group:'one',cost:3,p:.99},
];

test('R228–229: a cheap correlated pair cannot pretend to reach 98 percent',()=>{
  assert.deepEqual(planRead(trio,3,2)?.ids,['a','b']);
  assert.deepEqual(groupPlan(trio,3)?.ids,['c']);
  assert.equal(groupPlan(trio,3)?.success,.99);
  assert.equal(groupPlan(trio,3)?.expected,3);
  assert.equal(groupPlan(trio,0),undefined);
  assert.equal(groupPlan([],4),undefined);
  assert.equal(groupPlan(trio,1)?.ids[0],'a');
  assert.deepEqual(groupPlan(trio.map(x=>({...x,group:undefined})),3),planRead(trio,3,2));
  for(const delta of [{group:''},{group:' '},{group:1},{p:0},{cost:1.1},{id:'a'}])
    assert.throws(()=>groupPlan([trio[0]!,{...trio[1]!,...delta} as Offer],5));
  assert.throws(()=>groupPlan(trio,-1));
  assert.throws(()=>groupPlan(Array.from({length:13},(_,i)=>({...trio[0]!,id:String(i)})),5));
});

test('R230: pick a different eligible source after failure, and retain fallback if a prior model is contradicted',()=>{
  const [a,b,c]=[{id:'a',cost:1,p:.9,group:'g'},{id:'b',cost:2,p:.95,group:'g'},{id:'c',cost:5,p:.8,group:'h'}];
  const list=[a,b,c] as Offer[];
  assert.equal(choose(list,6,'both'),'a');
  assert.equal(choose(list,5,'independent',a),'b');
  assert.equal(choose(list,5,'both',a),'c');
  assert.equal(choose(list,4,'both',a),'b');
  assert.equal(choose(list,1,'both',a),undefined);
  assert.equal(choose(list,5,'both',{...a,p:1}),'b');
  assert.equal(choose(trio,4,'both',trio[2]),'b');
  assert.equal(choose([a],5,'both',a),undefined);
  for(const m of methods)assert.equal(choose([],9,m),undefined);
});

test('R229: every small two-stage plan agrees with a separate exhaustive bound and is independent of array order',()=>{
  const round=(x:number)=>Math.round(x*1e9);
  const score=(plan:Offer[])=>{
    const a=plan[0]!,b=plan[1];
    // Worst intersection is the smaller marginal within a known fault group.
    const union=b?a.p+b.p-(a.group===b.group?Math.min(a.p,b.p):a.p*b.p):a.p;
    return [-round(Math.min(.98,union)),round(a.cost+(b?.cost??0)*(1-a.p)),-round(union),
      a.cost+(b?.cost??0),a.id,plan.length,b?.id||''];
  };
  let n=0;
  for(let code=0;code<64;code++)for(let groups=0;groups<8;groups++)for(let cap=0;cap<=6;cap++){
    const input=trio.map((item,i)=>({...item,p:[.45,.8,.95,1][(code>>(2*i))&3]!,group:String((groups>>i)&1)}));
    const options=input.flatMap(a=>[[a],...input.filter(b=>a!==b).map(b=>[a,b])])
      .filter(path=>path.reduce((s,v)=>s+v.cost,0)<=cap)
      .sort((a,b)=>{
        const x=score(a),y=score(b);
        for(let j=0;j<x.length;j++)if(x[j]!==y[j])return x[j]!<y[j]!?-1:1;
        return 0;
      });
    const ids=options[0]?.map(row=>row.id);
    assert.deepEqual(groupPlan(input,cap)?.ids,ids);
    assert.deepEqual(groupPlan(input.toReversed(),cap)?.ids,ids);
    const independent=input.map(x=>({...x,group:x.id}));
    assert.deepEqual(groupPlan(independent,cap),planRead(independent,cap,2));
    n++;
  }
  assert.equal(n,3584);
});
