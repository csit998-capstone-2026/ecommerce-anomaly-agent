import {test} from 'node:test';
import assert from 'node:assert/strict';
import {maskedProducts,knownDayCase,arms} from '../scripts/stock-order/cases.ts';
import {acceptBusinessInput} from '../src/runtime/intake.ts';

test('I08/12 fixed deterministic panels use a common pre-drawn six-day mask and common traffic',()=>{
  const counts=new Map(),ids=new Set();
  for(let n=0;n<192;n++){
    const trio=maskedProducts(n);
    assert.deepEqual(trio.map(x=>x.arm),arms);
    if(n===31)assert.deepEqual(trio,maskedProducts(31));
    for(const e of trio){
      assert.equal(e.index,n);
      assert.equal(e.tier,n%3);
      counts.set(e.fault,(counts.get(e.fault)??0)+1);
      assert.ok(!ids.has(e.input.diagnosisCase.caseId));ids.add(e.input.diagnosisCase.caseId);
      assert.deepEqual(e.dates,trio[0]!.dates);
      assert.deepEqual(e.dates,[...new Set(e.dates)].sort());assert.equal(e.dates.length,6);
      assert.equal(Date.parse(e.dates[5]!)-Date.parse(e.dates[0]!),8*86_400_000);
      const {baselineWindow:b,anomalyWindow:a}=e.input.diagnosisCase;
      assert.ok(e.dates.every(d=>d>=a.start&&d<=a.end));
      const stock=e.complete.observations.filter(x=>x.metric==='stock_on_hand'&&x.observedDate>=a.start);
      const zeros=stock.flatMap((row,i)=>row.value===0?[i]:[]);
      if(e.arm==='paid'){
        assert.deepEqual(zeros,[]);
        assert.ok(e.complete.observations.some(x=>x.metric==='units_sold'&&x.observedDate>=a.start&&x.value===0));
      }else{
        assert.ok(zeros.length>=4&&zeros.length<=6);
        for(let i=1;i<zeros.length;i++)assert.equal(zeros[i]!-zeros[i-1]!,e.arm==='block'?1:2);
        assert.ok(stock.some(row=>row.value===0&&e.dates.includes(row.observedDate)));
      }
      assert.ok(stock.some(row=>row.value!>0&&e.dates.includes(row.observedDate)));
      const fixed=(x:typeof e)=>x.complete.observations.filter(o=>o.observedDate<=b.end||['price','visitors','promotion_active'].includes(o.metric))
        .map(o=>[o.metric,o.observedDate,o.value]);
      assert.deepEqual(fixed(e),fixed(trio[0]!));
    }
  }
  assert.deepEqual(Object.fromEntries(counts),{absent:144,missing:144,error:144,stale:144});
  for(const n of [-1,1.5,192,Infinity])assert.throws(()=>maskedProducts(n));
});
test('I08/12 only the target daily inventories change, stale values do not disclose the original',()=>{
  for(const e of [...[0,1,2,3,131].flatMap(maskedProducts),knownDayCase(4)]){
    for(const x of [e.input,e.complete])acceptBusinessInput(x);
    assert.equal(e.complete.observations.length,168);
    const check=(o:any)=>o.metric==='stock_on_hand'&&e.dates.includes(o.observedDate);
    assert.deepEqual(e.input.observations.filter(o=>!check(o)),e.complete.observations.filter(o=>!check(o)));
    const hidden=e.input.observations.filter(check);
    assert.equal(hidden.length,e.fault==='absent'?0:6);
    if(e.fault==='stale')assert.ok(hidden.every(r=>r.value===37&&r.sourceUpdatedAt!.slice(0,10)<r.observedDate));
    else assert.ok(hidden.every(r=>r.status===e.fault&&r.value===null&&r.sourceUpdatedAt===null));
  }
  assert.throws(()=>knownDayCase(96));
});
