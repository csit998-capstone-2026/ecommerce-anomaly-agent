import {test} from 'node:test';
import assert from 'node:assert/strict';
import {casesFor} from '../scripts/market/generate.ts';
import {assess,inspectMix,rollup} from '../scripts/sales-mix-study.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {salesMix} from '../web/evidence-reader.js';

test('R371: independent day and path calculation checks denominator, identity, rounding and direction',async()=>{
  const token=await localTokenizer();
  const example=casesFor('confirmation',0).find(p=>p.truth.scenario==='lateSupply')!;
  const {task,result}=await inspectMix(example.input,token);
  const r=assess(example,task,result);
  assert.equal(r.state,'ready');
  assert.equal(r.delta,'-75.00');
  assert.deepEqual(r.contribution,['-45.00','-21.84','-8.16']);
  assert.deepEqual(r.counts,[14,10]);
  assert.equal(r.raw,-110);
  assert.equal(r.several,true);
  assert.equal(r.offset,false);
  assert.equal(r.orderSensitive,true);
  assert.deepEqual(r.excluded,{stock:4});
  assert.equal(r.decision,'traffic_decline');
  assert.equal(r.order,'uvso');
  for(const damage of [
    (d:any)=>{d.after.used++},(d:any)=>{d.after.excluded[0].date='2022-04-28'},
    (d:any)=>{d.before.count++},(d:any)=>{d.breakdown.parts[0].effect='-45.01'},
    (d:any)=>{d.breakdown.parts[0].effect='-45.02';d.breakdown.parts[1].effect='-21.82'},
    (d:any)=>{d.breakdown.parts[2].low='0.00'},(d:any)=>{d.diverges=true},
    (d:any)=>{d.weekdays[0].recent[2]='99'},(d:any)=>{d.breakdown.net='-74.99'},
  ]){
    const d=structuredClone(result);damage(d);
    assert.throws(()=>assess(example,task,d),undefined,damage.toString());
  }
  assert.throws(()=>assess(example,task,null));
  assert.throws(()=>assess(casesFor('confirmation',1)[0]!,task,result));
});

test('R371: early stops cannot be counted as decomposed; no two rows for a single case',async()=>{
  const token=await localTokenizer();
  const cases=casesFor('development',0);
  const rows=[];
  for(const e of cases){
    const {task,result}=await inspectMix(e.input,token);
    const row=assess(e,task,result);
    rows.push(row);
    if(row.state==='notRead'){
      assert.equal(salesMix(task),null);
      assert.ok(!Object.hasOwn(row,'delta'));
    }
  }
  const metrics=rollup(rows);
  assert.equal(metrics.total,13);
  assert.equal(metrics.products,1);
  assert.equal(metrics.ready+metrics.notRead+metrics.limited,13);
  assert.ok(metrics.notRead>0&&metrics.ready>0);
  assert.throws(()=>rollup([...rows,rows[0]!]));
});
