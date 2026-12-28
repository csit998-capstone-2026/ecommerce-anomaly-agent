import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {createRunStore} from '../src/runtime/run-store.ts';
import {buildDashboard} from '../src/server.ts';
import {diagnoseWithTools,type DiagnosisReport} from '../src/agent/diagnose.ts';
import {makeFixture} from '../src/data/fixtures.ts';
import {estimateTokensHeuristic} from '../src/algorithms/context-budget.ts';

const sample=()=>{
  const {diagnosisCase,observations}=makeFixture('stockout',1);
  return {diagnosisCase,observations,synthetic:true};
};
async function terminal(store:ReturnType<typeof createRunStore>,id:string){
  for(let i=0;i<300;i++){
    const job=store.get(id)!;
    if(job.finishedAt)return job;
    await delay(5);
  }
  throw Error('No terminal response');
}

const changes:Record<string,(r:DiagnosisReport)=>void>={
  advice:r=>{r.recommendation='错误复用另一商品的经营建议'},
  trace:r=>{r.trace[0].detail='其他任务的调度轨迹'},
  steps:r=>{r.trace[1].step=99},
  traceEnd:r=>{r.trace.pop()},
  repairs:r=>{r.repairRounds+=1},
  counter:r=>{r.tokenAccounting='provided-counter'},
  budget:r=>{r.contextBudgetTokens=500000},
  counterAndSum:r=>{r.context.estimatedTokens++;r.context.items[0].estimatedTokens++},
  omit:r=>{
    const dropped=r.context.items.pop()!;
    r.context.omittedIds.push(dropped.id);
    r.context.estimatedTokens-=dropped.estimatedTokens;
  },
};
for(const [field,change] of Object.entries(changes))test('R59-R61: quarantine a coherent-looking change to '+field,async()=>{
  const store=createRunStore(buildDashboard,{diagnose:async(...args)=>{
    const r=await diagnoseWithTools(...args);
    change(r);
    return r;
  }});
  try{
    const job=await terminal(store,store.submit(sample(),'once').runId);
    assert.equal(job.status,'failed');
    assert.equal(job.failureCode,'inconsistent');
    assert.equal(job.report,undefined);
    assert.equal(job.dashboard,undefined);
    await assert.rejects(store.diagnoseNow(sample()),{code:'INCONSISTENT_REPORT',status:500});
    assert.equal(store.operations().direct.failed,1);
  }finally{store.stop()}
});

test('R61: per-job counting cache avoids repeated work without leaking across reports or repeating a tool read',async()=>{
  const calls=new Map<string,number>();
  const store=createRunStore(buildDashboard,{contextTokenCounter:text=>{
    calls.set(text,(calls.get(text)??0)+1);
    return estimateTokensHeuristic(text);
  }});
  try{
    const first=await terminal(store,store.submit(sample()).runId);
    assert.equal(first.status,'completed');
    assert.equal(first.report?.tokenAccounting,'provided-counter');
    assert.ok(calls.size>0);
    assert.ok([...calls.values()].every(n=>n===1));
    assert.equal(store.operations().adapters.calls,first.report!.queriedMetrics.length);
    const next=await store.diagnoseNow(sample());
    assert.deepEqual(next.report.context,first.report?.context);
    assert.ok([...calls.values()].every(n=>n===2));
    assert.equal(store.operations().adapters.calls,2*first.report!.queriedMetrics.length);
  }finally{store.stop()}
});

test('R61: empty context is valid when the configured window really leaves zero room',async()=>{
  const store=createRunStore(buildDashboard,{diagnose:(scope,tools,config)=>
    diagnoseWithTools(scope,tools,{...config,contextWindowTokens:128,reservedContextTokens:128})});
  try{
    const job=await terminal(store,store.submit(sample()).runId);
    assert.equal(job.status,'completed');
    assert.equal(job.report?.contextBudgetTokens,0);
    assert.deepEqual(job.report?.context.items,[]);
  }finally{store.stop()}
});
