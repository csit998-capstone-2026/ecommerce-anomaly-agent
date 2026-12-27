import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {matrix,methods,review,bias,score,type Row} from '../scripts/desk-contention/matrix.ts';
import {lock,serialize,parse} from '../scripts/desk-contention.ts';

const make=(short=false):Row[]=>matrix(short).map(key=>{
  const {method,maker,receipt,first}=key;
  const winner=method==='now'?1-receipt:method==='turn'?maker:first;
  const agent=method==='fresh'||method==='warm';
  return {...key,winner,statuses:winner?[412,201]:[201,412],confirm:[200,404],version:4,
    attempts:24+(method==='warm'?2:0),busy:0,checks:2,reads:18,tasks:3,
    reuse:agent?[method==='warm',method==='warm']:null};
});

test('F75–78 same 32 crossed conditions, different orders, balanced per process pair and block',()=>{
  const rows=matrix(false);assert.deepEqual(rows,matrix(false));assert.equal(rows.length,480);
  const blocks=Map.groupBy(rows,k=>k.block);
  assert.equal(blocks.size,15);
  assert.equal(Map.groupBy(rows,k=>k.pair).size,5);
  const orders=new Set<string>();
  for(const [b,trials] of blocks){
    const codes=trials.map(k=>[k.method,k.maker,k.receipt,k.first].join(''));
    assert.equal(codes.length,32);assert.equal(new Set(codes).size,32);
    assert.ok(trials.every(x=>x.pair===Math.floor(b/3)));
    orders.add(codes.join(' '));
  }
  assert.equal(orders.size,15);
  assert.deepEqual(matrix(true),rows.slice(0,32));
});

test('F79–80 distinguish the generating endpoint, first caller, and last replay requester from the winner',()=>{
  const r=review(make(),false);
  assert.equal(r.n,480);
  for(const k of methods){
    const m=r.byMethod[k];
    assert.equal(m.n,120);assert.equal(m.a,60);
    assert.equal(m.receipt,k==='now'?0:60);
    assert.equal(m.first,['fresh','warm'].includes(k)?120:60);
    assert.equal(m.maker,k==='turn'?120:60);
    assert.deepEqual(m.changed,k==='now'?{toA:60,toB:0,same:0}:{toA:0,toB:0,same:60});
  }
  assert.deepEqual(r.decision,{bound:true,sensitive:true});
  assert.equal(r.byPair.length,5);
  assert.deepEqual(bias(30,30,[42,0,90]),{bound:true,sensitive:true});
  assert.deepEqual(bias(30,29,[42,0,90]),{bound:false,sensitive:false});
  assert.deepEqual(bias(31,45,[78,0,90]),{bound:false,sensitive:false});
  assert.deepEqual(bias(0,35,[41,79,1]),{bound:true,sensitive:false});
  assert.deepEqual(bias(30,30,[78,41,90]),{bound:true,sensitive:true});
  assert.equal(review(make(true),true).decision,null);
  const win=make().filter(x=>x.method==='now').map(x=>({...x,winner:x.receipt}));
  assert.deepEqual(score(win).changed,{toA:0,toB:60,same:0});
  assert.throws(()=>score([...win.slice(1),win[1]!]));
});
test('F81–82 reject swapped or forged rows before comparison, including false reuse and hidden attempts',()=>{
  const original=make();
  for(const change of [
    (x:any)=>x.reverse(),(x:any)=>x.splice(1,1),(x:any)=>x[17]=x[18],
    (x:any)=>x[0].sku='redacted',(x:any)=>x[1].block++,(x:any)=>x[2].winner=1-x[2].winner,
    (x:any)=>x[2].statuses=[201,201],(x:any)=>x[5].confirm=[200,200],
    (x:any)=>x[3].busy=-1,(x:any)=>x[6].checks--,(x:any)=>x[7].attempts=2,
    (x:any)=>x.find((r:any)=>r.method==='fresh').reuse=[false,true],
    (x:any)=>x.find((r:any)=>r.method==='warm').reuse=[true,false],
    (x:any)=>x[6].tasks=0,(x:any)=>x[7].version=5,(x:any)=>x[2].reads=0
  ]){
    const rows=structuredClone(original);change(rows);
    assert.throws(()=>review(rows,false));
  }
});
test('F81–82 lock plan assets and verify every anonymous record, including the final count and file ending',async()=>{
  const fingerprint=await lock();
  const s=serialize(make(true),fingerprint,true);
  assert.equal(parse(s,fingerprint,true).n,32);
  assert.doesNotMatch(s,/owner|skuId|127\.0|command|run-|sourceVersion|inputVersion|note|followup\.sqlite/);
  for(const damaged of [s.trimEnd(),s.slice(0,-120),s+'\n',s.replace('"busy":0','"busy":1'),s.replace('"reads":18','"reads":16')]){
    assert.throws(()=>parse(damaged,fingerprint,true));
  }
  assert.throws(()=>parse(s,'1'.repeat(64),true));assert.throws(()=>parse(s,fingerprint,false));
  const before=(await readFile('eval/results/desk-capacity.ndjson','utf8')).trimEnd().split('\n').slice(1,-1).map(v=>JSON.parse(v).event);
  assert.equal(before.filter(e=>e.winner===0).length,250);
  assert.equal(before.filter(e=>e.winner===(e.n-1)%2).length,500);
});
