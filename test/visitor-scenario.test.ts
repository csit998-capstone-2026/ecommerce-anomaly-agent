import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {dailyProjection} from '../src/runtime/measurements.ts';
import {visitorSheet} from '../web/review-sheet.js';
import {simulate,design,labels,confirmDesign,identity} from '../scripts/traffic/simulator.ts';

test('R531–534: disjoint products, shared observed histories, four patterns and two independent periods',()=>{
  const dev=design('development'),hold=design('confirmation');
  assert.deepEqual([dev.length,hold.length],[24,192]);
  assert.equal(new Set([...dev,...hold].map(id=>identity(id))).size,216);
  assert.equal(new Set(dev.map(x=>x.cell)).size,24);
  assert.equal(new Set(hold.map(x=>x.cell)).size,24);
  assert.deepEqual([new Set(dev.map(x=>x.level)).size,new Set(dev.map(x=>x.weeks)).size,new Set(dev.map(x=>x.pattern)).size],[3,2,4]);
  for(const d of dev)assert.equal(hold.filter(v=>v.cell===d.cell).length,8);
  assert.doesNotThrow(()=>confirmDesign(hold,'confirmation'));
  assert.throws(()=>confirmDesign(hold.reverse(),'confirmation'));
  assert.throws(()=>confirmDesign([...dev.slice(1),dev[1]!],'development'));
  assert.throws(()=>confirmDesign(dev,'confirmation'));
});

test('R532,R533: only visits already in the shop can appear in the report, added people and their purchase draw remain separate',()=>{
  // These products use a third namespace, independent of both registered batches.
  for(const spec of design('fixture')){
    const examples=simulate(spec);
    assert.deepEqual(examples.map(e=>e.kind),labels);
    assert.deepEqual(simulate(spec),examples);
    assert.equal(examples.length,8);
    const [ordinary,outage,,,,quality]=examples;
    assert.deepEqual(ordinary!.data,quality!.data);
    assert.deepEqual(ordinary!.target,quality!.target);
    assert.equal(ordinary!.expected/2,quality!.expected);
    assert.ok(ordinary!.realized>=quality!.realized);
    assert.equal(outage!.data.observations.filter(o=>o.metric==='stock_on_hand'&&o.value===0).length,4);
    const signatures=new Set();
    for(const e of examples){
      const file=acceptBusinessInput(e.data);
      const body=JSON.stringify(file);
      assert.doesNotMatch(body,/additions|expected|realized|visitorRecovery|paymentChance|weight|quality|outage/);
      const count=spec.weeks*7+14;
      assert.equal(file.observations.length,count*3);
      assert.ok(e.expected>=0&&Number.isSafeInteger(e.realized));
      assert.equal(e.target.length,14);
      const {series}=dailyProjection(file.observations);
      const r=visitorSheet({run:{...file.diagnosisCase,queriedMetrics:['visitors','units_sold','stock_on_hand']},series});
      if(r.status==='ready'){
        assert.deepEqual(r.days.map((d:any)=>d.delta),e.target);
        assert.equal(r.additions,e.target.reduce((sum,x)=>sum+x,0));
      }else assert.ok(['not_down','denominator','no_gap'].includes(r.status));
      signatures.add(hash('sha256',JSON.stringify(series.slice(0,spec.weeks*7))));
    }
    assert.equal(signatures.size,1);
  }
});
