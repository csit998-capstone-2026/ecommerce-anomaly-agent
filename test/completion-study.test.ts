import {test} from 'node:test';
import assert from 'node:assert/strict';
import {simulate,oracle,enumerateBoundaries,publicPairs,assess,controlledCases} from '../scripts/completion-study.ts';

test('R139: independent check includes both sides of every positive crossing and no undetermined release',()=>{
  const grid=enumerateBoundaries();
  assert.equal(grid.cases,31200);
  assert.equal(grid.both,10400);
  assert.equal(grid.open+grid.certain+grid.both,grid.cases);
  assert.equal(grid.errors,0);
});
test('R140: mask only entries with genuine counts, preserve calendar and keep observed positive-day selection explicit',async()=>{
  const {cases,inventory,maskCounts}=await publicPairs();
  assert.equal(inventory.candidates,240);
  assert.equal(inventory.eligible+inventory.excluded,240);
  assert.equal(inventory.observed+inventory.unknown,60*56);
  assert.equal(inventory.observed,2823);
  assert.ok(inventory.excluded>0&&inventory.eligible>0);
  assert.equal(cases.length,4*inventory.eligible);
  assert.deepEqual(Object.values(maskCounts),Array(4).fill(inventory.eligible));
  for(const r of cases){
    assert.equal(r.full.observations.length,10);
    assert.ok(r.full.observations.every(o=>o.status==='ok'&&o.value!>0));
    assert.ok([6,8].includes(r.partial.observations.length));
    assert.ok(r.partial.observations.every(o=>r.full.observations.some(v=>v.observationId===o.observationId&&v.value===o.value)));
  }
});

test('R141: the ideal lower bound agrees with exhaustive reveal sets independent of order',()=>{
  // Tiny integer examples use an explicit unbounded end point for every
  // unknown side. 500 dwarfs the largest known total in this test.
  for(const B of [1,13,48,70])for(const A of [1,5,22,60]){
    const x=[1,7,21],y=[1,4,12];
    const exact=oracle(B,A,5,6,x,y);
    let least=7;
    for(let bits=0;bits<64;bits++){
      const vals=(side:number[],offset:number,fill:number)=>side.reduce((s,v,i)=>s+((bits>>(i+offset))&1?v:fill),0);
      const signal=(X:number,Y:number)=>10*5*(A+vals(y,3,Y))<=9*6*(B+vals(x,0,X));
      if(signal(0,500)===signal(500,0))least=Math.min(least,bits.toString(2).replaceAll('0','').length);
    }
    assert.equal(exact,least);
  }
});

test('R141: no peek, no arbitrary early stop, no mismatched calendar and controls count exactly once',()=>{
  const rows=controlledCases();
  assert.equal(rows.length,1728);
  const group=rows.filter(r=>r.group===rows[0]!.group);
  assert.equal(group.length,36);
  const caseA=group.find(r=>r.mask==='interleaved')!;
  const base=simulate(caseA);
  assert.ok(base.adaptive>0);
  assert.ok(base.ideal<=base.adaptive&&base.adaptive<=base.full);
  for(const row of group){
    const result=simulate(row);
    assert.equal(result.errors,0);
    if(row.mask==='full')assert.equal(result.full,0);
  }
  const wrong=structuredClone(caseA);
  wrong.partial.observations[0]!.value=55555555;
  assert.throws(()=>simulate(wrong));
  const missing=structuredClone(caseA);
  missing.full.observations.pop();
  assert.throws(()=>simulate(missing));
});

test('R142: require both data sources and both cost comparators, with zero wrong decisions',()=>{
  const primary={adaptive:20,original:20,shorter:20,errors:0};
  assert.equal(assess(primary,primary,0).usePriority,false);
  assert.equal(assess(primary,{...primary,adaptive:18},0).usePriority,true);
  assert.equal(assess(primary,{...primary,adaptive:18,shorter:17},0).usePriority,false);
  assert.equal(assess({...primary,errors:1},{...primary,adaptive:18},0).useBoundary,false);
  assert.equal(assess({...primary,errors:1},{...primary,adaptive:18},0).usePriority,false);
  assert.equal(assess(primary,{...primary,adaptive:18},1).useBoundary,false);
});
