import {test} from 'node:test';
import assert from 'node:assert/strict';
import {line,readLog,locked,settings,percentile} from '../scripts/desk-study/review.ts';

const stamp='b'.repeat(64);
const start=Date.UTC(2026,11,27,12,10,11);
function fixture(mode:'trial'|'long'='trial'){
  const {limit,pause,rotate}=settings(mode);
  const records:any[]=[{kind:'header',mode,stamp,when:new Date(start).toISOString()}];
  for(let n=1;n<=limit;n++){
    const elapsed=(n-1)*(pause||200);
    records.push({kind:'row',n,start:elapsed,wall:elapsed,ms:160,requests:32,busy:0,winner:n%2,
      tasks:3,reads:18,statuses:[201,200,409,201,200,201,412,404,...n%2?[]:[201]],
      items:n,events:4*n+Math.floor(n/2),closed:Math.floor(n/2),revision:n%2?4:5,
      historyChecks:2,reopens:n%rotate?0:1,recoveries:n%rotate?0:4});
  }
  const elapsed=limit*(pause||200);
  records.push({kind:'footer',n:limit+1,start:elapsed,wall:elapsed,ms:295,requests:limit*4+11,busy:0,
    tasks:limit===500?1:0,reads:limit===500?6:0,statuses:limit===500?[409,404,201]:[201],verified:limit,
    reopens:2,items:limit,events:4*limit+limit/2+1,closed:limit/2+1,historyChecks:2*limit,recoveries:2*limit});
  return records;
}
function encode(batch:any[]){
  let previous='0'.repeat(64);
  return batch.map(value=>{
    const data=line(value,previous);
    previous=JSON.parse(data).digest;return data;
  }).join('');
}
const review=(rows:any[],mode:'trial'|'long'='trial')=>readLog(encode(rows),stamp,mode);
test('F33–F35: timing and capacity checks remain separate from command and receipt counts',()=>{
  const rows=fixture('long'),out=review(rows,'long');
  assert.equal(out.status,'complete');assert.equal(out.totals?.events,2251);
  assert.equal(out.totals?.reopens,22);assert.equal(out.totals?.closed,251);
  assert.equal(out.totals?.historyChecks,2000);assert.equal(out.totals?.recoveries,1080);
  assert.equal(out.totals?.winnerA,250);assert.equal(out.totals?.tasks,1501);
  assert.equal(out.span,50000000);assert.equal(out.rows,500);
  assert.equal(out.p95,160);assert.equal(percentile([3,1,9,7],.5),3);
  rows[1].start++;
  assert.equal(review(rows,'long').status,'timing-failed');
  const late=fixture('long');late.at(-1).start+=10001;
  assert.equal(review(late,'long').status,'timing-failed');
  const drift=fixture('long');drift[3].wall+=15001;
  assert.equal(review(drift,'long').status,'timing-failed');
  assert.throws(()=>locked(review(rows,'long')));
  assert.throws(()=>locked(review(fixture())));
  assert.doesNotThrow(()=>locked(out));
});
test('F35–F36: partial logs, errors, inconsistent totals and mixed batches are never successful',()=>{
  const rows=fixture(),bytes=encode(rows);
  assert.equal(review(rows).status,'complete');
  for(const text of [encode(rows.slice(0,3)),bytes.slice(0,-1),bytes.slice(0,-20)]){
    const r=readLog(text,stamp,'trial');
    assert.equal(r.status,'unfinished');assert.ok(r.rows>=2);
  }
  assert.equal(review([...rows.slice(0,3),{kind:'failed',n:3}]).status,'failed');
  for(const change of [(v:any)=>v[1].n++,(v:any)=>v[1].statuses[6]=201,(v:any)=>v[2].events++,
    (v:any)=>v[1].owner='private',(v:any)=>v[1].tasks--,(v:any)=>v[1].reopens=1,
    (v:any)=>v[1].revision=3,(v:any)=>v[2].recoveries=0,(v:any)=>v[1].winner=2,
    (v:any)=>v[1].historyChecks=0,(v:any)=>v[1].requests=1,(v:any)=>v[0].stamp='c'.repeat(64),
    (v:any)=>v.at(-1).verified--,(v:any)=>v.at(-1).statuses=[409,404,201],(v:any)=>v.at(-1).reopens=0,
    (v:any)=>v.push(v[0]),(v:any)=>v.splice(2,1)]){
    const other=structuredClone(rows);change(other);
    assert.throws(()=>review(other));
  }
  assert.throws(()=>readLog(bytes.replace('"ms":160','"ms":180'),stamp,'trial'));
  assert.throws(()=>readLog(bytes,stamp,'long'));
  assert.throws(()=>readLog(bytes+'garbage',stamp,'trial'));
  assert.throws(()=>settings('other' as any));
});

test('F34/F38: service, launcher, protocol, exercise and evaluator are all in the version stamp',async()=>{
  const {identity}=await import('../scripts/desk-study.ts');
  const stamp=await identity();
  for(const key of ['scripts/followup/model.ts','scripts/followup/ledger.ts','scripts/followup/server.ts',
    'scripts/followup/start.ts','examples/two-price-gaps.json','specs/003-operator-followup/capacity.md',
    'scripts/desk-study/live.ts','scripts/desk-study/review.ts','scripts/desk-study.ts',
    'scripts/desk-study/worker.ts','scripts/desk-study/client.ts','test/desk-capacity.test.ts','e2e/desk-capacity.test.ts']){
    assert.match(stamp.files[key]!,/^[0-9a-f]{64}$/);
  }
  assert.match(stamp.engine,/^[0-9a-f]{64}$/);
  assert.equal((await identity()).digest,stamp.digest);
});
