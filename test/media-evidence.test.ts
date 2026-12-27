import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {sources,proof,originalConnection} from '../scripts/media/evidence.ts';
import {assemble,material,runs} from '../scripts/ledger-publication.ts';

test('F140–143: reconstruct both connection generations and retain the two stopped capacity attempts',async()=>{
  const raw=await sources(),v=await proof(raw);
  assert.equal(await originalConnection(),v.before);
  assert.notEqual(v.before,v.current);
  assert.equal(v.before,'78f0a279f3b80e2331df55d5e4ef4dbd371b08a582194a2577da932c9a111a73');
  assert.equal(v.current,'ed5f77c79fb35c4b8b817ba835ffe05e773b0f47196ce2c4a7b739d69768300e');
  assert.deepEqual(v.capacity.map(x=>x.rows),[49,185,500,500,500]);
  assert.deepEqual(v.capacity.map(x=>x.status),['failed','failed','complete','complete','complete']);
  assert.deepEqual(v.capacity.map(x=>x.totals.busy),[0,0,0,0,1]);
  assert.equal(v.trial.requests,40);assert.equal(v.trial.byServer[0].detached,2);
  assert.equal(v.trial.byServer[1].detached,0);
  assert.deepEqual(assemble(await material(await runs())).connection,v);
  assert.deepEqual(JSON.parse(await readFile('eval/results/ledger-review.json','utf8')).connection,v);
  const altered=Buffer.from('["different"]');
  await assert.rejects(originalConnection(altered));
  for(const [k,value] of Object.entries(raw)){
    const missing={...raw};delete missing[k];
    await assert.rejects(proof(missing));
    await assert.rejects(proof({...raw,[k]:value.slice(0,-1)}));
    await assert.rejects(proof({...raw,[k]:value+' '}));
  }
  await assert.rejects(proof({...raw,path:'extra'}));
});
test('F142: retain the earlier aggregate-only run separately from fully checkable copies and four crossed conditions',async()=>{
  const p=await proof(await sources());
  assert.equal(p.first.contention.retention,'summary');
  assert.notEqual(p.first.copy.digest,p.files.copies);assert.notEqual(p.first.contention.trace,p.files.crossed);
  for(const r of [p.first.contention,p.crossed]){
    assert.equal(r.n,480);assert.equal(r.totals.checks,960);
    assert.deepEqual(Object.values(r.byMethod).map((v:any)=>v.n),[120,120,120,120]);
  }
  for(const r of [p.first.copy.result,p.copies]){
    assert.equal(r.n,64);assert.equal(r.historyChecks,6176);assert.equal(r.receiptChecks,24704);
    assert.equal(r.bindingChecks,18528);assert.equal(r.orders.part.after,16);
  }
});
