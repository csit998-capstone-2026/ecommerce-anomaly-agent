import assert from 'node:assert/strict';
import {test} from 'node:test';
import {methods} from '../scripts/grouped-routing.ts';
import {draws,conditions,scoreRequest,compareProfiles,assess,type Event} from '../scripts/paired-routing-study.ts';

const given:Event={profile:0,index:0,condition:'known',budget:6,mixture:1,
  paths:[{id:'a',cost:1,p:.9,group:'x'},{id:'b',cost:2,p:.95,group:'x'},{id:'c',cost:5,p:.8,group:'y'}],
  truth:[{group:'x',p:.9,ok:false},{group:'x',p:.95,ok:false},{group:'y',p:.8,ok:true}]};
const close=(n:number,m:number)=>assert.ok(Math.abs(n-m)<1e-9);

test('R232: a separate random stream fixes paired conditions without method-specific outcomes',()=>{
  const a=draws(3),b=draws(3);
  assert.deepEqual(a,b);
  assert.equal(a.length,3*48*8);
  for(const [i,r] of a.entries()){
    assert.equal(r.condition,conditions[i%conditions.length]);
    assert.equal(r.profile,Math.floor(i/(48*8)));
    const reference=a[i-i%conditions.length]!;
    assert.deepEqual(r.paths.map(x=>x.cost),reference.paths.map(x=>x.cost));
    assert.deepEqual(r.truth.map(x=>x.p),reference.truth.map(x=>x.p));
    assert.equal(r.budget,reference.budget);
    if(r.condition==='known')for(const x of r.truth)for(const y of r.truth)
      if(x.group===y.group&&x.p<=y.p&&x.ok)assert.equal(y.ok,true);
  }
});

test('R233–234: calculate the actually replanned backup, actual spend and the theoretical union separately',()=>{
  const old=scoreRequest(given,'independent'),pair=scoreRequest(given,'both');
  assert.deepEqual(old.ids,['a','b']);
  assert.deepEqual(pair.ids,['a','c']);
  close(old.success,.95);close(old.expected,1.2);
  close(pair.success,.98);close(pair.expected,1.5);
  assert.deepEqual([old.ok,old.cost,old.reads],[0,3,2]);
  assert.deepEqual([pair.ok,pair.cost,pair.reads],[1,6,2]);
  const partial=scoreRequest({...given,mixture:.5},'independent');
  close(partial.success,.5*(.95+.995));
  const revoked=scoreRequest({...given,revoked:'c'},'both');
  assert.deepEqual(revoked.ids,['a','b']);
  const passed=scoreRequest({...given,truth:given.truth.map(x=>({...x,ok:true}))},'both');
  assert.deepEqual(passed.ids,pair.ids);
  assert.deepEqual([passed.ok,passed.cost,passed.reads],[1,1,1]);
  const single=scoreRequest({...given,budget:1},'both');
  assert.deepEqual(single.ids,['a']);close(single.success,.9);
  const noPath=scoreRequest({...given,paths:[],truth:[]},'both');
  assert.deepEqual([noPath.ids,noPath.reads,noPath.cost,noPath.ok,noPath.success],[[],0,0,0,0]);
});

test('R234–235: no over-budget identities, direction of costs and hard eligibility thresholds',()=>{
  for(const r of draws(4)){
    const original=scoreRequest(r,'independent').ids;
    for(const m of methods){
      const t=scoreRequest(r,m);
      assert.ok(t.cost<=r.budget&&t.reads<=2&&t.ids.length===new Set(t.ids).size);
      if(r.condition==='independent'&&m!=='reliable')assert.deepEqual(t.ids,original);
    }
  }
  const p=compareProfiles([.9,.9,.8],[.9,.85,.9],1);
  assert.deepEqual([p.win,p.tie,p.loss],[1,1,1]);
  const c=compareProfiles([7,6,10],[6,9,8],-1);
  assert.deepEqual([c.win,c.tie,c.loss],[2,0,1]);
  const ref={success:.9,expected:4},strong={success:.91,expected:5},ok={success:.905,expected:5};
  assert.equal(assess(ref,strong,ok,true),true);
  for(const row of [{success:.904,expected:5},{success:.905,expected:5.1}]){
    assert.equal(assess(ref,strong,row,true),false);
  }
  assert.equal(assess(ref,strong,ok,false),false);
});
