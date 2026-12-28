import {test} from 'node:test';
import assert from 'node:assert/strict';
import {design,simulate} from '../scripts/traffic/simulator.ts';
import {record,table,choose,checkRecord,registration} from '../scripts/visitor-study.ts';

test('R531–536: a frozen fixture supports only aggregate development checks, known duplicate records are deliberate',async()=>{
  const products=design('fixture');
  const rows=products.map(product=>record(product,simulate(product)));
  assert.equal(rows.length,24);
  const selected=choose(rows);
  assert.equal(typeof selected.index,'number');
  const result=table(rows,selected.index);
  assert.equal(result.all.products,24);
  assert.equal(result.all.eligible+Object.values(result.excluded).reduce((a:number,b:any)=>a+b,0),192);
  assert.equal(result.byLevel.light.products,8);
  assert.equal(result.byPattern.flat.products,6);
  assert.equal(result.byKind.quality.products,24);
  const plan=await registration();
  assert.equal(plan.rowsPerProduct,8);
  assert.equal(plan.partitions.development.length,24);
  assert.equal(plan.partitions.confirmation.length,192);
  assert.doesNotThrow(()=>checkRecord(rows,'fixture'));
  for(const row of rows){
    const [a,,,,,weaker]=row.observations;
    assert.equal(a!.input,weaker!.input);
    assert.notEqual(a!.kind,weaker!.kind);
    assert.equal(a!.expected/2,weaker!.expected);
    assert.deepEqual(a!.facts?.estimate,weaker!.facts?.estimate);
  }
});

test('R539: never accept a recorded score with different inputs, reference, missing reasons, or product type',()=>{
  const rows=design('fixture').map(p=>record(p,simulate(p)));
  for(const change of [
    (r:any)=>r.reverse(),(r:any)=>r[0].product.pattern='weekend',
    (r:any)=>r[1].observations[1].kind='combined',
    (r:any)=>r[0].observations[0].input='9'.repeat(64),
    (r:any)=>r[0].observations[0].expected++,
    (r:any)=>r[0].observations[1].state='unused',
    (r:any)=>r[0].observations[1].reference='0'.repeat(64),
    (r:any)=>r[2].observations.splice(4,1),
    (r:any)=>r.flatMap((x:any)=>x.observations).find((o:any)=>o.facts).facts.estimate.candidate++,
  ]){
    const copy=structuredClone(rows);change(copy);
    assert.throws(()=>checkRecord(copy,'fixture'),change.toString());
  }
});
