import test from 'node:test';
import assert from 'node:assert/strict';
import { switches, controlsFor, paired, summarizeFactors, verifyEndpoints } from '../scripts/confirmation-factors.ts';
import { confirmationData, type Decision, type Prediction } from '../scripts/confirmation.ts';

const labels = confirmationData().labels;
const yes = labels.find(x => x.scenario === 'A')!;
const stop = labels.find(x => x.scenario === 'I')!;
function predicted(decision: Decision): Prediction {
  return { decision, status:decision==='defer'?'insufficient':'supported', reads:['units_sold','visitors'],
    reason:'test', initial:null, later:null };
}
function sample() {
  return [yes,stop].map(x=>({id:x.caseId, values:switches.map(s=>predicted(
    s[0]==='1'&&s[2]==='1'? x.primary : x===yes?'defer':'stockout'))}));
}

test('factor codes match the specified bit order, reject malformed masks and cover all 16 cells',()=>{
  assert.equal(switches.length,16);
  assert.equal(new Set(switches).size,16);
  assert.deepEqual(controlsFor('1010'),{availability:true,weekday:false,phase:true,accounting:false});
  assert.deepEqual(controlsFor('0101'),{availability:false,weekday:true,phase:false,accounting:true});
  for (const bad of ['111','10000','10a0']) assert.throws(()=>controlsFor(bad));
});

test('factor comparisons distinguish interacting, isolated and inert mechanisms without double counting',()=>{
  const summary=summarizeFactors([yes,stop],sample());
  assert.equal(summary.cells['1111'].correct,2);
  assert.equal(summary.cells['0000'].falseStrong,1);
  assert.equal(summary.cells['0000'].missed,1);
  for (const key of ['availability','phase'] as const) {
    const f=summary.effects[key];
    assert.equal(f.full.correct,2);
    assert.equal(f.full.falseStrong,-1);
    assert.equal(f.full.won,2);
    assert.equal(f.alone.correct,0);
    assert.deepEqual(f.range,[0,2]);
    assert.equal(f.pairs.length,8);
    assert.deepEqual(f.full.scenarios,{A:1,I:1});
  }
  assert.deepEqual(summary.effects.weekday.range,[0,0]);
  assert.deepEqual(summary.effects.accounting.range,[0,0]);
});

test('equal totals still show offsetting errors and extra reads',()=>{
  const rows=sample();
  rows[1]!.values[15]=predicted('stockout');
  rows[1]!.values[15]!.reads.push('price');
  rows[1]!.values[0]=predicted('defer');
  const delta=paired([yes,stop],rows,'0000','1111');
  assert.deepEqual([delta.correct,delta.won,delta.lost,delta.reads],[0,1,1,1]);
  assert.deepEqual(delta.scenarios,{A:1,I:-1});
});

test('incomplete, repeated, misaligned or impossible outcomes fail before aggregation',()=>{
  const check=(rows:ReturnType<typeof sample>)=>summarizeFactors([yes,stop],rows);
  assert.throws(()=>check(sample().slice(0,1)));
  assert.throws(()=>check(sample().reverse()));
  const repeated=sample();
  repeated[1]!.id=repeated[0]!.id;
  assert.throws(()=>check(repeated));
  for (const change of [(p:Prediction)=>{p.status='supported';},
    (p:Prediction)=>{p.reads.push(...Array(5).fill('price'));},
    (p:Prediction)=>{p.decision='unknown' as Decision;p.status='supported';}]) {
    const rows=sample(); change(rows[0]!.values[0]!); assert.throws(()=>check(rows));
  }
  const short=sample();short[1]!.values.pop();assert.throws(()=>check(short));
});

test('both frozen endpoints require exact agreement including reason and read order',()=>{
  const rows=sample();
  const old=rows.map((x,i)=>({label:[yes,stop][i]!,base:structuredClone(x.values[0]!),default:structuredClone(x.values[15]!)}));
  verifyEndpoints(rows,old);
  for(const i of [0,15]) {
    const copy=sample(); copy[0]!.values[i]!.reads.reverse();
    assert.throws(()=>verifyEndpoints(copy,old));
    const changed=sample();changed[1]!.values[i]!.reason='changed';
    assert.throws(()=>verifyEndpoints(changed,old));
  }
});
