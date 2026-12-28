import assert from 'node:assert/strict';
import test from 'node:test';
import {hash} from 'node:crypto';
import type {Offer} from '../scripts/grouped-routing.ts';
import {planRead} from '../src/algorithms/read-routing.ts';
import {makeRetryPlanner,retrySlots,retryMethods,retryKey,retryBucket} from '../scripts/retry-budget/choice.js';

const engine=makeRetryPlanner(planRead);
const initial={id:'A',cost:1,p:.9,group:'same'};
const options=[initial,{id:'B',cost:2,p:.95,group:'same'},{id:'C',cost:2,p:.8,group:'other'}];
const scale=64e12;
const hist=(x:any,name='balanced')=>Array.from({length:retrySlots},(_,slot)=>engine.pick(x,name,slot));
test('B01–B12: an ordinary retry, a common outage and a bound across both models at identical cost',()=>{
  const x=engine.plan(options,2,initial);
  assert.equal(retrySlots,64);assert.equal(x.reference,'B');assert.equal(x.cap,2);assert.equal(x.reason,'ready');
  assert.deepEqual(x.alternatives.map((a:any)=>[a.id,a.independent/1e12,a.common/1e12]),[['B',.995,.95],['C',.98,.98]]);
  assert.deepEqual(hist(x,'reference'),Array(64).fill('B'));
  assert.deepEqual(hist(x,'conservative'),Array(64).fill('C'));
  assert.equal(hist(x,'single').filter(v=>v==='C').length,64);
  assert.equal(hist(x,'half').filter(v=>v==='C').length,32);
  assert.equal(hist(x,'average').filter(v=>v==='C').length,64);
  assert.equal(hist(x).filter(v=>v==='C').length,43);
  assert.equal(x.models.reference.regret/scale,.03);
  assert.equal(x.models.single.regret/scale,.015);
  assert.equal(x.models.balanced.regret/scale,43*.015/64);
  assert.equal(x.models.balanced.costNumerator,128);
  assert.deepEqual(x,engine.plan([...options].reverse(),2,{...initial}));
  for(const invalid of [-1,64,1.5,NaN,null])assert.throws(()=>engine.pick(x,'balanced',invalid));
  assert.throws(()=>engine.pick(x,'unknown',0));
});
test('B02–07: the cap is the actual current retry, not a speculative plan, and it never expands after removing an expensive path',()=>{
  const x={id:'B',p:.88,cost:1,group:'g'},y={id:'C',p:.991,cost:9,group:'other'};
  const cheap={...initial,group:'g'};
  const offers=[cheap,x,y];
  assert.deepEqual(planRead(offers,10,2)!.ids,['A','B']);
  const refreshed=engine.plan(offers,9,cheap);
  assert.equal(refreshed.cap,9);assert.equal(refreshed.reference,'C');
  const withdraw=engine.plan([cheap,x],9,cheap);
  assert.equal(withdraw.cap,1);assert.equal(withdraw.reference,'B');
  const expensive=engine.plan([initial,...options.slice(1,2),{...options[2],cost:3}],12,initial);
  assert.equal(expensive.cap,2);
  assert.deepEqual(expensive.alternatives.map((v:any)=>v.id),['B']);
  assert.deepEqual(hist(expensive),Array(64).fill('B'));
  for(const [offer,remaining] of [[[],2],[options,0],[[initial],1]] as const){
    const no=engine.plan(offer,remaining,initial);
    assert.equal(no.reason,'no_backup');assert.equal(no.reference,null);assert.equal(no.cap,0);
    for(const m of retryMethods)assert.equal(engine.pick(no,m,8),undefined);
  }
});
test('B04 B11–12: no group, impossible failure, excess precision and untrusted estimates',()=>{
  for(const [alter,why] of [
    [{group:undefined},'unknown_group'],[{p:1},'inconsistent'],[{p:.9999998},'precision']
  ] as const){
    const x=engine.plan(options.slice(1),2,{...initial,...alter});
    assert.equal(x.reason,why);assert.equal(x.reference,'B');
    for(const name of retryMethods)assert.deepEqual(hist(x,name),Array(64).fill('B'));
  }
  const noGroup=engine.plan(options.map(r=>({...r,group:undefined})),2,initial);
  assert.equal(noGroup.reason,'unknown_group');
  for(const bad of [{group:''},{group:12},{group:'a'.repeat(97)},{cost:0},{cost:1.5},{p:0},{p:Infinity},{p:1.1},{id:' '}]){
    assert.throws(()=>engine.plan([{...options[1],...bad}],20,initial));
    assert.throws(()=>engine.plan([],20,{...initial,...bad}));
  }
  assert.throws(()=>engine.plan([options[1],options[1]],9,initial));
  for(const invalid of [-1,NaN,.8])assert.throws(()=>engine.plan(options,invalid,initial));
  assert.throws(()=>engine.plan(Array.from({length:13},(_,i)=>({...options[1],id:'k'+i})),50,initial));
  const largest=Array.from({length:12},(_,i)=>({...options[1],id:'k'+i,cost:1_000_000,p:(1_000_000-i)/1e6}));
  assert.equal(engine.plan(largest,1_000_000,initial).reference!==null,true);
  assert.equal(JSON.stringify(options).includes('common'),false);
});

test('B04 B11: repeat and concurrent callers use exactly the specified field order',async()=>{
  const version='a'.repeat(64);
  const expected=JSON.stringify(['retry-budget.v1',version,'units_sold','A']);
  assert.equal(retryKey(version,'units_sold','A'),expected);
  const actual=await Promise.all(Array.from({length:24},()=>retryBucket(version,'units_sold','A')));
  assert.deepEqual(actual,Array(24).fill(hash('sha256',expected,'buffer')[0]!%64));
  assert.equal(new Set(await Promise.all(Array.from({length:256},(_,i)=>
    retryBucket(hash('sha256',String(i)),'visitors','A')))).size>50,true);
  assert.throws(()=>retryKey(version,'unknown','A'));
  assert.throws(()=>retryKey('bad','price','A'));assert.throws(()=>retryKey(version,'price',''));
});

// Independent oracle: all legal pairs and all 65 splits. Use direct event
// products and absolute endpoint success, not the proposal's helper functions.
function brute(rows:Offer[],failed:Offer,remaining:number){
  const live=rows.filter(r=>r.id!==failed.id&&r.cost<=remaining);
  const original=planRead(live,remaining,1)?.ids[0];
  if(!original)return null;
  const max=live.find(v=>v.id===original)!.cost;
  const first=Math.round(failed.p*1e6);
  const options=live.filter(r=>r.cost<=max).map(r=>{
    const p=Math.round(r.p*1e6),ind=1e12-(1e6-first)*(1e6-p);
    return {ind,common:r.group===failed.group?1e6*Math.max(first,p):ind};
  });
  const a=Math.max(...options.map(x=>x.ind)),b=Math.max(...options.map(x=>x.common));
  let best=Infinity,one=Infinity;
  for(const x of options){
    one=Math.min(one,64*Math.max(a-x.ind,b-x.common));
    for(const y of options)for(let i=0;i<=64;i++){
      const loss=Math.max(a*64-i*x.ind-(64-i)*y.ind,b*64-i*x.common-(64-i)*y.common);
      best=Math.min(best,loss);
    }
  }
  return {best,one,max,original};
}
test('B09–11 B22: compressed choices agree with all budget-feasible pair splits and never exceed the fallback cost',()=>{
  let state=41872;
  const draw=(n:number)=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return Math.floor(state/2**32*n)};
  let solved=0,changed=0;
  for(let i=0;i<4096;i++){
    const failed={id:'first',cost:1,p:(1+draw(999999))/1e6,group:'g'};
    const budget=draw(18);
    const opts=Array.from({length:1+draw(11)},(_,j)=>({id:'r'+j,group:draw(3)?'g':'h',
      p:[.5,.98,1,1e-6,.999999,(1+draw(999999))/1e6][draw(6)]!,cost:1+draw(15)}));
    const gold=brute(opts,failed,budget),x=engine.plan(opts,budget,failed);
    if(!gold){assert.equal(x.reason,'no_backup');continue}
    solved++;
    assert.equal(x.reason,'ready');assert.equal(x.models.balanced.regret,gold.best);
    assert.equal(x.models.single.regret,gold.one);
    if(gold.best<gold.one)changed++;
    assert.equal(x.cap,gold.max);assert.equal(x.reference,gold.original);
    for(const name of retryMethods){
      const parts=x.models[name].parts;
      assert.equal(parts.reduce((s:number,v:any)=>s+v.n,0),64);
      for(const v of parts){
        const o=opts.find(z=>z.id===v.id);
        assert.ok(o&&o.cost<=gold.max&&o.cost<=budget&&v.n>0);
      }
      assert.ok(Number.isSafeInteger(x.models[name].regret));
    }
  }
  assert.ok(solved>2000&&changed>0);
});
