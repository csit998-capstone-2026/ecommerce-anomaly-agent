import assert from 'node:assert/strict';
import {bias,methods} from './matrix.ts';

// The second run printed its aggregates and a digest. There is no second
// raw trace. Reconcile its block totals and keep its evidentiary status.
export function repeatView(data:any,signature:string){
  assert.equal(data.signature,signature);assert.equal(data.retention,'summary');assert.match(data.trace,/^[a-f0-9]{64}$/);
  assert.equal(data.n,480);assert.equal(data.byPair.length,5);
  assert.equal(data.totals.reads,8640);assert.equal(data.totals.checks,960);assert.equal(data.totals.tasks,1440);
  assert.ok(Number.isSafeInteger(data.totals.busy)&&data.totals.busy>=0&&data.totals.attempts>=9840+data.totals.busy);
  for(const key of methods){
    const parts=data.byPair.map((p:any)=>p[key]),roll=data.byMethod[key];
    for(const r of parts){
      assert.equal(r.n,24);
      for(const k of ['a','maker','receipt','first'])assert.ok(Number.isInteger(r[k])&&r[k]>=0&&r[k]<=24);
      const {toA,toB,same}=r.changed;
      assert.ok([toA,toB,same].every(x=>Number.isInteger(x)&&x>=0));assert.equal(toA+toB+same,12);
      assert.equal(r.receipt,12+toB-toA);
    }
    for(const k of ['n','a','maker','first','receipt'])assert.equal(roll[k],parts.reduce((n:number,v:any)=>n+v[k],0));
    for(const k of ['toA','toB','same'])assert.equal(roll.changed[k],parts.reduce((n:number,v:any)=>n+v.changed[k],0));
  }
  const {receipt,changed}=data.byMethod.now;
  assert.deepEqual(bias(receipt,changed.toA+changed.toB,methods.slice(1).map(k=>data.byMethod[k].receipt)),data.decision);
  return data;
}
