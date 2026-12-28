import assert from 'node:assert/strict';
import test from 'node:test';
import {exercise} from '../scripts/retail/http.ts';
import {screen,weekly,timeline} from '../scripts/retail/case.ts';

function sample(i:number){
  const seen=[...Array(14).fill(10),...Array(14).fill(8),...Array(14).fill(i%2?10:9)];
  const slot=i%8,store='TX_1',sku='EXERCISE_'+i;
  const signal=weekly(screen(slot,store,sku,seen.slice(0,28)),seen.slice(28));
  return {slot,store,sku,seen,signal};
}

test('W21: only 28 sales days go to the actual service. Two identical POSTs, one task, original receipt and an offline recheck',async()=>{
  const ids=new Set<string>(),n=24;
  let posts=0;
  const group=Array.from({length:n},(_,i)=>sample(i));
  const summary=await exercise(group,async(url,init)=>{
    assert.ok(String(url).startsWith('http://127.0.0.1:'));
    if(String(url).endsWith('/api/runs')){
      const packet=JSON.parse(String(init!.body)),index=Number(packet.diagnosisCase.skuId.split('_')[1]);
      assert.equal(packet.observations.length,28);
      assert.ok(packet.observations.every((r:any)=>r.observedDate<=timeline(index%8)[27]!&&r.metric==='units_sold'));
      ids.add(new Headers(init!.headers).get('idempotency-key')!);posts++;
    }
    return fetch(url,init);
  });
  assert.equal(ids.size,n);assert.equal(posts,2*n);
  assert.equal(summary.confirmed,n);assert.equal(summary.replays,n);assert.equal(summary.downloads,n);
  assert.equal(summary.steady,12);assert.equal(summary.below,12);assert.equal(summary.tasks,n);
  assert.equal(summary.receipts,n);assert.equal(summary.strong,0);
  assert.ok(summary.reads>=24);assert.doesNotMatch(JSON.stringify(summary),/EXERCISE_|TX_1|run-|127\.0\.0/);
});
test('W21: altered publication, future in the input and broken recheck parity fail the audit',async()=>{
  const x=sample(0);
  await assert.rejects(exercise([x],async(url,init)=>{
    const r=await fetch(url,init);
    if(!String(url).endsWith('/report'))return r;
    const json=await r.json();json.inputVersion='a'.repeat(64);
    return Response.json(json,{headers:r.headers});
  }));
  await assert.rejects(exercise([{...x,seen:[...x.seen,50]}]));
  await assert.rejects(exercise([{...x,signal:{...x.signal,state:'steady'}}]));
});
