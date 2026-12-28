import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {businessOutcome} from '../src/runtime/business-state.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {reviewDirection} from '../scripts/direction/signal.js';
import {inspectReport} from '../scripts/direction/artifact.js';
import {examples} from '../scripts/direction/generate.ts';
import {rollup,material,renderOffline,compileModule,checkPins} from '../scripts/direction-display.ts';

async function first(){
  const data=examples('confirmation',2)[3]!.input,inputVersion=versionOf(data);
  const report=await diagnoseWithTools(data.diagnosisCase,createSnapshotReadTools(data,inputVersion),{synthetic:true});
  return {...report,runId:'run-07bb08b4-99c3-40ad-a731-7125bc276789',inputVersion,outcome:businessOutcome(report)};
}
test('D28–D29: validate the visible report identity and intake, do not accept a swapped product or stale receipt',async()=>{
  const r=await first();
  const expected={id:r.runId,version:r.inputVersion,store:r.diagnosisCase.storeId,sku:r.diagnosisCase.skuId,
    before:r.diagnosisCase.baselineWindow,after:r.diagnosisCase.anomalyWindow,outcome:'investigate'};
  assert.deepEqual(inspectReport(r,reviewDirection,expected),reviewDirection(r));
  assert.deepEqual(inspectReport(r,reviewDirection),reviewDirection(r));
  for(const field of Object.keys(expected))assert.throws(()=>inspectReport(r,reviewDirection,{...expected,[field]:'other'}));
  for(const change of [
    (x:any)=>x.diagnosisCase.storeId='other',(x:any)=>x.observations[0].skuId='other',
    (x:any)=>x.observations[1].observationId=x.observations[0].observationId,
    (x:any)=>x.observations[10].metric='nonexistent',(x:any)=>x.queriedMetrics.pop(),
    (x:any)=>x.salesSummary.anomalyDailyAverage=903,(x:any)=>x.ranking[0].caseId='unknown',
    (x:any)=>x.verification.caseId='unknown',(x:any)=>x.trace.pop(),(x:any)=>x.inputVersion='abc',
    (x:any)=>x.outcome='normal',(x:any)=>x.runId='other',(x:any)=>x.evidence[0].observationIds[0]='gone'
  ]){const bad=structuredClone(r);change(bad);assert.throws(()=>inspectReport(bad,reviewDirection))}
  for(const bad of [null,'',r.observations,examples('confirmation',2)[3]!.input])assert.throws(()=>inspectReport(bad,reviewDirection));
});
test('D30–D34: bind offline examples and both output surfaces to the measured algorithm and original result files',async()=>{
  const results=await rollup();
  assert.equal(results.all.n,3240);
  assert.equal(results.all.methods.selected.correct,2190);
  assert.equal(results.loose.methods.selected.correct,2209);
  assert.equal(results.all.methods.selected.reads-results.all.methods.adaptive.reads,64);
  assert.equal(results.all.methods.allOrders.correct,2192);
  assert.equal(results.decision.m4,false);assert.equal(results.decision.m5,false);
  const samples=await material();
  assert.deepEqual(samples.map(s=>s.key),['joint','late','miss','missing','return','single']);
  assert.deepEqual(samples[0]!.review.votes,{joint:7,late:0});
  assert.equal(samples[1]!.review.full.drop,124);assert.equal(samples[1]!.review.votes.late,6);
  assert.equal(samples[2]!.review.stable.joint,true);
  assert.equal(samples[3]!.review.askOrders,true);
  assert.ok(samples[4]!.review.full.restocked);
  for(const s of samples){
    assert.ok(s.input.synthetic);
    assert.doesNotMatch(JSON.stringify(s.input),/"(scenario|impacts|primary|loose|answer|noPrimary)"/);
  }
  const css=await readFile('scripts/direction/display.css','utf8');
  const signal=await readFile('scripts/direction/signal.js','utf8');
  const live=await compileModule(),page=await renderOffline(samples,results);
  for(const html of [page,live]){
    assert.ok(html.includes(signal.trim()));assert.doesNotMatch(html,/localStorage|sessionStorage|eval\(|\.innerHTML\s*=/);
  }
  assert.ok(css.length>100);
  assert.match(page,/connect-src 'none'/);assert.doesNotMatch(page,/\bfetch\s*\(/);
  assert.ok(Buffer.byteLength(page)<1_000_000);
  const pins=await checkPins();assert.equal(Object.keys(pins).length,7);
  await assert.rejects(checkPins(async name=>Buffer.concat([await readFile(name),Buffer.from(' ')])));
});

test('D35: a plausible first direction still needs its own evidence, score, order and date coverage',async()=>{
  const source=await first();
  for(const f of [
    (r:any)=>r.ranking[0].score+=0.0001,
    (r:any)=>r.ranking[0].supportEvidenceIds.push(...r.ranking[0].supportEvidenceIds),
    (r:any)=>r.ranking[0].supportEvidenceIds=['unrelated'],
    (r:any)=>r.ranking[0].supportEvidenceIds=[],
    (r:any)=>r.evidence.push(r.evidence[0]),
    (r:any)=>r.evidence[0].polarity='not-a-direction',
    (r:any)=>r.evidence[0].strength=-1,
    (r:any)=>r.evidence[0].cause=r.evidence[0].cause==='stockout'?'traffic_decline':'stockout',
    (r:any)=>r.evidence[0].observationIds=[],
    (r:any)=>r.evidence[0].observationIds.push(r.evidence[0].observationIds[0]),
    (r:any)=>r.evidence[0].quality='1',
    (r:any)=>r.ranking.reverse(),
    (r:any)=>r.verification.initialCause='stockout',
    (r:any)=>r.salesSummary.anomalyDays--,
    (r:any)=>r.salesSummary.baselineDays++
  ]){
    const changed=structuredClone(source);
    f(changed);assert.throws(()=>inspectReport(changed,reviewDirection),/报告/,String(f));
  }
});
test('D37: local review accepts current scopes, tie breaks, missing and non-investigative reports',async()=>{
  const outcomes=new Set();
  for(const product of [0,12,17])for(const {input:d} of examples('development',product)){
    const inputVersion=versionOf(d);
    const r=await diagnoseWithTools(d.diagnosisCase,createSnapshotReadTools(d,inputVersion),{synthetic:true});
    const outcome=businessOutcome(r);
    outcomes.add(outcome);
    const answer=inspectReport({...r,outcome,inputVersion,runId:'run-03bb08b4-99c3-40ad-a731-7125bc276789'},reviewDirection);
    assert.deepEqual(answer,outcome==='investigate'?reviewDirection(r):{status:'other'});
  }
  assert.ok(outcomes.has('investigate')&&outcomes.has('normal')&&outcomes.has('uncertain'));
});
