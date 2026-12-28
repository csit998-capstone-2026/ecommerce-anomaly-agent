import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {localTokenizer} from '../src/experiments/replay.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {businessOutcome} from '../src/runtime/business-state.ts';
import {predatesObservedDay} from '../src/algorithms/daily-observations.ts';
import {rankCauses} from '../src/algorithms/ranking.ts';
import {verifyConclusion,summarizeSales} from '../src/algorithms/verification.ts';
import {fileText} from '../src/runtime/input-format.ts';
import {inspectInput,runDiagnosis} from '../scripts/standalone/engine.js';
import {reopen} from '../scripts/standalone/report.js';
import {walkReport} from '../scripts/decision-replay/walk.js';

const api={createSnapshotReadTools,diagnoseWithTools,rankCauses,summarizeSales,verifyConclusion,businessOutcome,
  predatesObservedDay,reopen,fileText};
const data=async(n:string)=>JSON.parse(await readFile(n.startsWith('0')?'data/mock-v1/files/examples/sample-'+n+'.json':n,'utf8'));
async function sample(n:string,update=(x:any)=>{},provided=false){
  const d=await data(n);
  update(d);
  const a=await inspectInput(JSON.stringify(d));
  const base=await runDiagnosis(a,a.inputVersion);
  if(provided){
    const tools=createSnapshotReadTools(a.input,a.inputVersion);
    const remote=await diagnoseWithTools(a.input.diagnosisCase,tools,{synthetic:d.synthetic,provenance:d.provenance,
      contextTokenCounter:await localTokenizer()});
    delete base.localEdition;
    Object.assign(base,remote);
  }
  return JSON.parse(JSON.stringify(base));
}
const query=(r:any)=>({type:'walk',scope:{store:r.diagnosisCase.storeId,sku:r.diagnosisCase.skuId,
  before:r.diagnosisCase.baselineWindow,after:r.diagnosisCase.anomalyWindow,outcome:r.outcome},file:new Blob([JSON.stringify(r)]),runId:r.runId,inputVersion:r.inputVersion});
const run=(r:any)=>walkReport(api,query(r));
const sku='examples/stock-gap.json';
const pay='examples/two-price-gaps.json';

test('D01–06 the first judgement uses only sales and traffic, last shows later stock and exact evidence contributions',async()=>{
  const report=await sample('02'),original=JSON.stringify(report);
  const result=await run(report);
  const [a,b]=result.rounds;
  assert.equal(result.rounds.length,2);
  assert.deepEqual(result.totals,{reads:3,repairs:0,rows:70,estimate:73,retained:70});
  assert.deepEqual(a.reads.map((x:any)=>[x.metric,x.count,x.quote,x.route,x.repeat]),
    [['units_sold',28,29,'index',false],['visitors',21,22,'index',false]]);
  assert.equal(a.retained,49);assert.equal(a.next,'stock_on_hand');assert.equal(a.status,'needs_data');
  assert.match(a.reason,/库存/);
  assert.equal(a.candidates[0].cause,'traffic_decline');assert.equal(a.candidates[0].score,1);
  assert.equal(a.candidates[0].change,null);
  assert.equal(a.candidates.find((x:any)=>x.cause==='stockout').facts.length,0);
  assert.doesNotMatch(JSON.stringify(a),/2025-06-01|较晚|后续加重/);
  assert.equal(b.reads.length,1);assert.equal(b.retained,70);
  assert.equal(b.status,'supported');assert.equal(b.next,null);
  assert.equal(result.outcome,'investigate');
  assert.equal(b.lead,'traffic_decline');assert.equal(b.later,'stockout');
  const line=b.candidates[1];
  assert.equal(line.score,0.4);assert.equal(line.change,0.4);
  assert.deepEqual(line.facts.map((f:any)=>[f.sign,f.strength,f.quality,f.time,f.delta,f.inContext]),[
    [1,1,1,.2,.2,'full'],[-1,.8,1,1,-.8,'full'],[1,1,1,1,1,'full']]);
  assert.equal(line.facts[1].onset,'2025-05-28');assert.equal(line.facts[1].day,'2025-06-01');
  assert.ok(line.facts[1].count>0);
  assert.deepEqual(result.context,{account:'heuristic',charge:641,limit:1024,full:4,short:0,omitted:0});
  assert.doesNotMatch(JSON.stringify(result),/export-A|0692eba580873564|observationId|s-2d4715|sourceUpdated/);
  assert.equal(JSON.stringify(report),original);
});

test('D02/D03 late and missing facts remain separate, including decline screening, repeated reads and missing sales',async()=>{
  const alter=(value:any)=>(d:any)=>{
    for(const r of d.observations)if(r.metric==='units_sold'){
      if(value==='stale')r.sourceUpdatedAt='2024-01-01T01:00:00Z';else r.value=value;
    }
  };
  for(const [word,expected] of [[100,'normal'],[0,'incomparable'],['stale','incomparable']] as const){
    const r=await run(await sample('02',alter(word)));
    assert.equal(r.outcome,expected);
    for(const stage of r.rounds){
      assert.deepEqual(stage.candidates,[]);assert.equal(stage.lead,null);
    }
    if(word==='stale'){
      assert.equal(r.rounds.length,2);
      assert.equal(r.rounds[0].next,'units_sold');
      const again=r.rounds[1].reads[0];
      assert.ok(again.repeat);assert.equal(again.stale,again.count);
      assert.equal(r.totals.rows,77);assert.equal(r.totals.retained,49);
      assert.match(r.rounds[1].reason,/复查/);
    }
  }
  const one=await run(await sample('02',d=>{d.observations=d.observations.filter((x:any)=>x.metric==='units_sold')}));
  assert.equal(one.outcome,'uncertain');assert.equal(one.rounds[0].reads[1].count,0);
  assert.equal(one.rounds[1].reads[0].count,0);assert.equal(one.rounds[1].reads[0].zero,0);
  const actual=await run(await sample('02'));
  assert.ok(actual.rounds[1].reads[0].zero>0);
  const missing=await run(await sample(sku));
  assert.equal(missing.rounds[1].reads[0].missing,6);
  assert.equal(missing.rounds[1].reads[0].zero,0);
  assert.equal(missing.rounds[2].lead,null);
  const price=await run(await sample(pay));
  assert.ok(price.rounds.length===5);
  assert.match(price.rounds.at(-1).reason,/2024-11-04/);
});
test('D04/D07 the recorded server tokenizer changes the digest, never earlier decisions',async()=>{
  const a=await sample('02'),b=await sample('02',undefined,true);
  const x=await run(a),y=await run(b);
  assert.deepEqual(x.rounds[0],y.rounds[0]);
  assert.deepEqual(y.context,{account:'provided-counter',charge:805,limit:1024,full:3,short:1,omitted:0});
  assert.deepEqual(y.rounds[1].candidates[1].facts.map((f:any)=>f.inContext),['full','full','summary']);
  const original=await sample('02',d=>{for(const row of d.observations)if(row.metric==='price')row.value+=100});
  assert.notEqual(a.inputVersion,original.inputVersion);
  assert.deepEqual(x.rounds,(await run(original)).rounds);
});

test('D06–07 reject trace forgeries that preserve the final stop, ranking and reference list',async()=>{
  const first=await sample('02');
  const mods=[
    (a:any)=>a.trace[0].detail='secret 1234',
    (a:any)=>a.trace[1].route.cost++,
    (a:any)=>a.trace[2].route.fallback=true,
    (a:any)=>a.trace[3].detail='get_sku_sales 返回 27 条逐日记录',
    (a:any)=>a.trace[8].metric='price',
    (a:any)=>a.trace[8].detail='needs_data: 不需要库存',
    (a:any)=>a.trace[11].extra=true,
    (a:any)=>a.trace[12].detail='insufficient: 不需要核查任何内容',
    (a:any)=>a.trace[1].route.kind='scan'
  ];
  for(const change of mods){
    const r=structuredClone(first);change(r);
    assert.doesNotThrow(()=>reopen(JSON.stringify(r)));
    await assert.rejects(run(r),/复算/);
  }
  for(const change of [(r:any)=>r.context.estimatedTokens++,(r:any)=>r.ranking[0].score-=.001,
    (r:any)=>r.verification.reason='secret 12345',(r:any)=>r.trace.pop(),(r:any)=>r.observations.reverse()]){
    const r=structuredClone(first);change(r);
    await assert.rejects(run(r),/复算/);
  }
  for(const overrides of [{runId:'other'},{type:'adopt'},{inputVersion:'a'.repeat(64)},{file:new Blob(['{}'])},
    {file:new Blob(['{"bad":"这是敏感信息"}'])}])await assert.rejects(walkReport(api,{...query(first),...overrides}),/复算/);
});
test('D06–07 no additional business metric can be used, even on an attempted retry',async()=>{
  const report=await sample('02'),reads:string[]=[];
  const guarded={...api,
    createSnapshotReadTools:(...args:Parameters<typeof createSnapshotReadTools>)=>{
      const tools=createSnapshotReadTools(...args);
      for(const path of tools.routing!.routes){
        const next=path.adapter.queryMetric;
        path.adapter.queryMetric=(m,s)=>{reads.push(m);return next(m,s)};
      }
      return tools;
    },
    async diagnoseWithTools(d:any,t:any){
      for(const route of t.routing.routes)try{await route.adapter.queryMetric('price')}catch{}
      throw Error('no private observations');
    }
  };
  await assert.rejects(walkReport(guarded,query(report)),/复算/);
  assert.deepEqual(reads,[]);
});
