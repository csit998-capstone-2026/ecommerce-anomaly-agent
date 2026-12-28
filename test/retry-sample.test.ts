import assert from 'node:assert/strict';
import test from 'node:test';
import {draws} from '../scripts/paired-routing-study.ts';
import {profile,scenario,states,legacy,schedules} from '../scripts/retry-budget/sample.ts';

test('B14–16 B23: balanced partitions, withheld outcomes, deterministic shocks and the same submitted input across regimes',()=>{
  assert.equal(states.length,10);assert.deepEqual(schedules.development,{n:64,seed:681703});
  assert.deepEqual(schedules.confirmation,{n:320,seed:892903});
  for(const k of ['development','confirmation'] as const){
    const count=Array(16).fill(0);
    const versions=new Set<string>();
    for(let i=0;i<schedules[k].n;i++){
      const p=profile(k,i);
      count[p.layer]++;
      assert.ok([4,6].includes(p.routes.length));
      assert.equal(p.draws.length,64);
      assert.ok(p.budget>=6&&p.budget<=16);
      assert.equal(new Set(p.routes.map(o=>o.id)).size,p.routes.length);
      for(const o of p.routes){
        assert.ok(o.cost>=1&&o.cost<=9&&o.p>=.45&&o.p<.999);
        assert.equal(Math.round(o.p*1e6)/1e6,o.p);
      }
      for(const d of p.draws){
        assert.match(d.version,/^[0-9a-f]{64}$/);versions.add(d.version);
        assert.equal(d.solo.length,p.routes.length);assert.equal(d.joint.length,p.routes.length);
      }
      if(i<5)assert.deepEqual(p,profile(k,i));
    }
    assert.deepEqual(count,Array(16).fill(schedules[k].n/16));
    assert.equal(versions.size,64*schedules[k].n);
    assert.throws(()=>profile(k,schedules[k].n));
  }
});
test('B15 B16: shared latent shocks and late withdrawal cannot enter an initial quote',()=>{
  const p=profile('development',7);
  const known=scenario(p,'common'),ind=scenario(p,'independent');
  assert.deepEqual(known.before,ind.before);assert.deepEqual(known.after,ind.after);
  assert.deepEqual(known.before,p.routes);
  for(const mode of states){
    const x=scenario(p,mode);
    assert.equal(x.actual.length,64);
    assert.ok(x.actual.every(r=>r.ok.length===p.routes.length));
    assert.deepEqual(x.actual.map(r=>r.version),known.actual.map(r=>r.version));
    assert.ok(x.before.every(o=>!Object.hasOwn(o,'ok')&&!Object.hasOwn(o,'trueP')));
    if(!['wrong','estimates','missing'].includes(mode))assert.deepEqual(x.before,known.before);
    if(mode==='withdraw')assert.equal(x.after.length,p.routes.length-1);
    if(mode==='price')assert.equal(x.after.reduce((s,r,i)=>s+r.cost-x.before[i]!.cost,0),3);
    if(mode==='missing')assert.ok(x.before.every(r=>r.group===undefined));
    if(mode==='estimates')assert.deepEqual(x.before.map(r=>r.p),p.routes.map(r=>r.p).reverse());
    const theta={independent:0,quarter:.25,half:.50,threeQuarters:.75}[mode]??1;
    assert.equal(x.theta,theta);
    for(const [i,s] of p.draws.entries()){
      const u=s.mode<theta?s.joint:s.solo;
      assert.deepEqual(x.actual[i]!.ok,p.routes.map((o,k)=>u[k]!<o.p));
      for(let b=0;b<p.routes.length;b++)for(let c=0;c<b;c++){
        if(p.routes[b]!.group===p.routes[c]!.group)assert.equal(s.joint[b],s.joint[c]);
      }
    }
  }
});
test('B24: legacy uses only the 96 old configurations and realized draws with the same observed group labels at both endpoints',()=>{
  const old=legacy(),reference=draws();
  assert.equal(old.length,96);
  const known=reference.filter(r=>r.condition==='known'),ind=reference.filter(r=>r.condition==='independent');
  for(const [i,s] of old.entries()){
    assert.equal(s.common.actual.length,48);
    assert.deepEqual(s.common.before,s.independent.before);
    assert.deepEqual(s.common.before,known[i*48]!.paths);
    assert.deepEqual(s.common.actual.map(x=>x.ok),known.slice(i*48,i*48+48).map(r=>r.truth.map(t=>t.ok)));
    assert.deepEqual(s.independent.actual.map(x=>x.ok),ind.slice(i*48,i*48+48).map(r=>r.truth.map(t=>t.ok)));
    assert.equal(s.common.theta,1);assert.equal(s.independent.theta,0);
  }
});
