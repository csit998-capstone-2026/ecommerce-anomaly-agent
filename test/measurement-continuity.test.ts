import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {compareRepair,reviewHistory} from '../scripts/runtime-comparison.ts';
import {summarizeTrials} from '../eval/repair-study.ts';
import {hash} from 'node:crypto';

const read=(file:string)=>readFile(new URL('../eval/'+file,import.meta.url));
const old=JSON.parse(await read('archive/review-r372/repair-study.json').then(x=>x.toString()));
const now=JSON.parse(await read('results/repair-study.json').then(x=>x.toString()));

test('R402–404: pin the earlier measurements independently, including the previous time run',async()=>{
  const result=await reviewHistory();
  assert.equal(result.pairs,14);
  assert.equal(result.ordinary,10);
  assert.deepEqual(result.repair.local,{changed:17,removed:20,work:499});
  assert.deepEqual(result.repair.single,{changed:85,removed:100,work:2495});
  for(const path of ['archive/review-r372/market-confirmation.json','archive/review-r372/onset-sweep-time.json',
    'results/repair-study.json','results/invariance-study.json','results/mock-v1.json']){
    await assert.rejects(reviewHistory(async id=>{
      const b=await read(id);
      return id===path?Buffer.from(JSON.stringify({...JSON.parse(b.toString()),extra:true})):b;
    }),undefined,path);
  }
});
test('R403: recomputing a digest and its summary cannot hide a change of status, cost, access or method',()=>{
  const k=now.rows.findIndex((r:any,i:number)=>r.results.local.calls<old.rows[i].results.local.calls);
  assert.ok(k>=0);
  for(const alter of [
    (r:any)=>r.results.local.ledger.reverse(),(r:any)=>r.results.local.work--,
    (r:any)=>r.sample++,(r:any)=>r.results.restart.forbidden++,
    (r:any)=>r.results.local.state='held',(r:any)=>r.results.local.calls++,
  ]){
    const changed=structuredClone(now);
    alter(changed.rows[k]);
    changed.rowsDigest=hash('sha256',JSON.stringify(changed.rows));
    assert.throws(()=>{
      changed.summary=summarizeTrials(changed.rows);
      compareRepair(old,changed);
    },undefined,alter.toString());
  }
});
