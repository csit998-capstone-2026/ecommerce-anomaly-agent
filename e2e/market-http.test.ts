import {test} from 'node:test';
import assert from 'node:assert/strict';
import {marketHttp} from '../scripts/market-http.ts';

test('R355: the first product in each traffic band runs via localhost with unpriced defaults and no scenario in the request',async()=>{
  const submitted:string[]=[];
  const ledger=await marketHttp(async (url,opts)=>{
    const u=new URL(String(url));
    assert.equal(u.hostname,'127.0.0.1');
    if(u.pathname==='/api/runs'){
      const body=JSON.parse(String(opts?.body));
      assert.deepEqual(Object.keys(body).sort(),['diagnosisCase','observations','provenance','synthetic']);
      assert.ok(!JSON.stringify(body).includes('visitsHidden'));
      submitted.push(body.diagnosisCase.caseId);
    }
    return fetch(url,opts);
  });
  assert.equal(new Set(submitted).size,39);
  assert.equal(submitted.length,78);
  assert.equal(ledger.rows.length,39);
  assert.equal(ledger.counts.accepted,39);
  assert.equal(ledger.counts.completed,39);
  assert.equal(ledger.counts.receipts,39);
  assert.equal(ledger.counts.replayed,39);
  assert.equal(ledger.counts.reads,ledger.rows.reduce((n,x)=>n+x.reads.length,0));
  assert.doesNotMatch(JSON.stringify(ledger),/run-[a-f0-9-]{36}|127\.0\.0\.1|Idempotency-Key/);
});
test('R355: a changed default response, including a plausible different version, must fail the parity check',async()=>{
  let reached=false;
  await assert.rejects(marketHttp(async(url,opts)=>{
    const response=await fetch(url,opts);
    if(!String(url).endsWith('/report'))return response;
    reached=true;
    const body=await response.json();
    return Response.json({...body,inputVersion:'a'.repeat(64)},{headers:response.headers});
  }));
  assert.ok(reached);
});
