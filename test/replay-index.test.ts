import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createReplayIndex,KeyCapacityError,type Binding} from '../src/runtime/replay-index.ts';

test('R79: a still-visible report outlives either clock; an eviction expires exactly at the deadline',()=>{
  const keys=createReplayIndex(3);
  const a=keys.add('a','r1','x');
  const b=keys.add('b','r2','y');
  const c=keys.add('c','r3','z');
  a.expiresAt=200;b.expiresAt=100;c.expiresAt=50;
  keys.evict(a,20);keys.evict(b,21);
  assert.equal(keys.get('b',99)?.runId,'r2');
  assert.equal(keys.get('b',100),undefined);
  assert.equal(keys.get('c',120),c);
  const next=keys.add('b','r4','new');
  keys.evict(c,160);assert.equal(keys.get('c',161),undefined);
  assert.equal(keys.get('a',200),undefined);
  assert.equal(keys.get('b',300),next);
  assert.deepEqual(keys.stats(300),{limit:3,retained:1,protected:0,available:2,reclaimed:3,rejected:0,nextReleaseMs:null});
});
test('R79/R80: deterministic mixed order against an independent full-scan reference over 18,000 actions',()=>{
  const cap=41;
  let seed=197,now=0,rejected=0,reclaimed=0;
  const pick=(n:number)=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n);
  const keys=createReplayIndex(cap);
  const reference=new Map<string,{until:number|null;id:string;bound:Binding}>();
  for(let step=0;step<18000;step++){
    now+=pick(8);
    for(const [k,v] of reference)if(v.until!==null&&v.until<=now){reference.delete(k);reclaimed++}
    const key='k'+pick(96),item=reference.get(key);
    if(item&&item.until===null){
      // Expiry may predate eviction or tie with another expired entry.
      item.until=now+(pick(24)-1)*60;
      item.bound.expiresAt=item.until;
      keys.evict(item.bound,now);
      if(item.until<=now){reference.delete(key);reclaimed++}
    }else if(!item&&reference.size<cap){
      keys.requireSpace(now);
      const id='run'+step;
      reference.set(key,{until:null,id,bound:keys.add(key,id,'intent')});
    }else if(!item){
      assert.throws(()=>keys.requireSpace(now),KeyCapacityError);
      rejected++;
    }
    const times=[...reference.values()].flatMap(v=>v.until===null?[]:[v.until]);
    const stats=keys.stats(now);
    assert.deepEqual(stats,{limit:cap,retained:reference.size-times.length,protected:times.length,
      available:cap-reference.size,reclaimed,rejected,nextReleaseMs:times.length?Math.min(...times)-now:null});
    if(step%31===0)for(let i=0;i<96;i++){
      assert.equal(keys.get('k'+i,now)?.runId,reference.get('k'+i)?.id);
    }
  }
  assert.ok(reclaimed>300&&rejected>300);
});
test('R80: short retry floors to one second and occupied retention never evicts the pending job',()=>{
  const index=createReplayIndex(2);
  const old=index.add('old','1','a'),live=index.add('live','2','b');
  old.expiresAt=5201;
  index.evict(old,0);
  assert.throws(()=>index.requireSpace(200),{status:429,code:'KEY_CAPACITY',retryAfter:6});
  assert.throws(()=>index.requireSpace(5200.3),{retryAfter:1});
  assert.equal(index.stats(5200.3).nextReleaseMs,1);
  index.requireSpace(5201);
  assert.equal(index.get('live',5201),live);
});
