import {test} from 'node:test';
import assert from 'node:assert/strict';
import {equalDayPrice,priceRise} from '../src/algorithms/price-threshold.ts';
import {rankCauses} from '../src/algorithms/ranking.ts';
import {inspectFunnel} from '../src/algorithms/funnel-timeline.ts';
import {challenge} from '../scripts/operator-corpus.ts';
import {measurePriceBoundary} from '../scripts/price-study.ts';
import {confirmationData} from '../scripts/confirmation.ts';

test('R180: independent cent and fine-grained references probe permutations without multiplying the denominator',()=>{
  const r=measurePriceBoundary(20);
  assert.equal(r.cents.groups,60);
  assert.equal(r.fine.groups,60);
  for(const part of [r.cents,r.fine]){
    assert.equal(part.permutations,240);
    assert.equal(part.methods.exact.errors,0);
    assert.equal(part.methods.exact.orderSensitive,0);
    assert.equal(part.methods.sorted.orderSensitive,0);
  }
  assert.ok(r.cents.methods.floating.orderSensitive>0);
  assert.ok(r.fine.methods.tolerance.falseAlarms>0);
  assert.throws(()=>measurePriceBoundary(0));
});

const level=(...values:number[])=>equalDayPrice(values.map(x=>[x]));
const decision=(base:number,now:number)=>priceRise(level(base),level(now));
test('R177: inclusive 3% threshold on different decimal scales, no arbitrary tolerance, non-comparable baseline',()=>{
  for(const [base,exact,low,high] of [
    [3,3.09,3.0899999999999994,3.0900000000000003],
    [15,15.45,15.449999999999998,15.450000000000001],
    [1,1.03,1.0299999999999998,1.0300000000000002],
    [1e-100,1.03e-100,1.02999999e-100,1.03000001e-100],
    [1e120,1.03e120,1.029e120,1.031e120],
  ]){
    assert.equal(decision(base,exact),.15);
    assert.equal(decision(base,low),0);
    assert.ok(decision(base,high)!>=.15);
  }
  assert.equal(decision(1,1.19),.95);
  assert.equal(decision(1,1.2),1);
  assert.equal(decision(Number.MIN_VALUE,Number.MAX_VALUE),1);
  assert.equal(decision(10,0),0);
  assert.equal(decision(0,10),undefined);
  assert.equal(priceRise(level(),level(3)),undefined);
  assert.equal(priceRise(level(3),level()),undefined);
  for(const bad of [-1,NaN,Infinity])assert.throws(()=>level(bad));
});
test('R177–178: dates have equal weight even with unequal source counts and inverted order',()=>{
  const before=equalDayPrice([[2,2,2],[4]]);
  for(const values of [[3.09,3.09,3.09,3.09,3.09,3.08,3.1],[3.1,3.08,3.09,3.09,3.09,3.09,3.09]]){
    assert.equal(priceRise(before,level(...values)),.15);
  }
  assert.equal(priceRise(before,equalDayPrice([[3,3.18],[3.09,3.09,3.09]])),.15);
  assert.equal(priceRise(before,equalDayPrice([[3,3.179999],[3.09,3.09,3.09]])),0);
});
test('R178: conversion before an exact qualifying new offer keeps its timing and the day with or without a reversed extract',()=>{
  const source=[...challenge('development')].find(x=>x.label.scenario==='latePrice')!;
  const {input,label}=source;
  for(const value of [15.45,15.449999999999998,15.46]){
    const rows=input.observations.map(r=>r.metric==='price'?{...r,value:r.observedDate>=label.late!?value:15}:r);
    for(const source of [rows,rows.toReversed()]){
      const timing=inspectFunnel(input.diagnosisCase,source);
      assert.equal(timing?.timing.eventDay,value>=15.45?label.late:undefined);
    }
  }
});
test('R179: the previously observed price evidence variations have identical numerical fields',()=>{
  const inputs=confirmationData().inputs;
  for(const index of [28,68,77,78,84,132,149,163,186,187,188,195,234,242,251,278]){
    const {diagnosisCase:d,observations:rows}=inputs[index];
    const project=(o:typeof rows)=>rankCauses(d,o).evidence.map(({observationIds,...rest})=>
      ({...rest,observationIds:observationIds.toSorted()}));
    assert.deepEqual(project(rows),project(rows.toReversed()));
  }
});
