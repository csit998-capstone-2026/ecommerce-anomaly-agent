import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildSupplementPlan,applySupplement} from '../src/runtime/supplements.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {businessOutcome} from '../src/runtime/business-state.ts';
import {fileText} from '../src/runtime/input-format.ts';
import {runDiagnosis} from '../scripts/standalone/engine.js';
import {reopen} from '../scripts/standalone/report.js';
import {lesson} from '../scripts/local-update/lesson.ts';
import {eligibility,simulateStock,reviewStock} from '../scripts/stock-order/branches.js';

const {input,version,origin}=lesson(),api={buildSupplementPlan,diagnoseWithTools,businessOutcome,reopen,fileText};
const run=(x:any)=>runDiagnosis({input:x,inputVersion:versionOf(x)},versionOf(x));
const r=await run(input),plan=buildSupplementPlan(r,version);
const blob=(x:any)=>new Blob([JSON.stringify(x)]);
const msg=()=>({type:'stock',runId:r.runId,inputVersion:version,report:blob(r),slots:plan.slots});
test('I01–03 all 64 six-day worlds match fresh supplemented inputs or stop on the first unseen metric',async()=>{
  const prior=structuredClone(r),scope=new Set(r.queriedMetrics);
  assert.equal(eligibility(r,plan),'ok');
  const {actions,dates}=await reviewStock(api,msg());
  assert.deepEqual(r,prior);
  assert.deepEqual(dates,plan.slots.map(x=>x.observedDate).sort());
  assert.equal(actions.length,64);
  assert.equal(actions[0],'read:promotion_active');assert.equal(actions[63],'stockout');
  const trace=new Set();
  for(let mask=0;mask<64;mask++){
    const entries=dates.map((observedDate:string,i:number)=>({observedDate,metric:'stock_on_hand',
      value:mask&(1<<i)?0:mask%2?1_001+i:Math.floor(Number.MAX_SAFE_INTEGER/7)-i}));
    const terminal=await run(applySupplement(input,plan,{...origin,entries}));
    const hidden=terminal.queriedMetrics.find((metric:string)=>!scope.has(metric));
    if(hidden)trace.add(hidden);
    const name=terminal.outcome==='investigate'?
      (terminal.verification.initialCause??terminal.ranking[0].cause)+(terminal.verification.laterCause?'+stockout':''):terminal.outcome;
    assert.equal(actions[mask],hidden?'read:'+hidden:name,'world '+mask);
  }
  assert.ok(trace.has('promotion_active'));
});
test('I01 date scope is complete, read, short, single-metric and conflict-free',()=>{
  assert.equal(eligibility({...r,outcome:'normal'},plan),'screen');
  assert.equal(eligibility({...r,queriedMetrics:['units_sold','visitors']},plan),'unread');
  assert.equal(eligibility({...r,observations:Array(513)},plan),'size');
  const atLimit={...r,observations:[{metric:'stock_on_hand',value:Number.MAX_SAFE_INTEGER-5}]};
  assert.equal(eligibility(atLimit,plan),'range');
  assert.equal(eligibility(r,{...plan,conflictCount:1}),'conflict');
  assert.equal(eligibility(r,{...plan,total:70}),'incomplete');
  assert.equal(eligibility(r,{...plan,bulkRequired:true}),'incomplete');
  assert.equal(eligibility(r,{...plan,slots:[],total:0}),'length');
  assert.equal(eligibility(r,{...plan,slots:[...plan.slots,plan.slots[1]],total:7}),'length');
  for(const changed of [{metric:'price'},{window:'baseline'},{observedDate:'1999-01-02'},plan.slots[3]])
    assert.equal(eligibility(r,{...plan,slots:[{...plan.slots[0],...changed},...plan.slots.slice(1)]}),'mixed');
});
test('I01 stale, altered or wrong-version requests never start the what-if agent',async()=>{
  let starts=0;
  const checked={...api,diagnoseWithTools(){starts++;throw Error('not allowed')}};
  for(const change of [{type:'preview'},{inputVersion:'a'.repeat(64)},{runId:'some-other'},
    {slots:[...plan.slots].reverse()},{report:blob({...r,recommendation:'买更多'})},{report:blob(input)},
    {report:blob({})},{report:{size:16*1024*1024+1}}])
    await assert.rejects(()=>reviewStock(checked,{...msg(),...change}));
  assert.equal(starts,0);
});
test('I05 do not read any other columns, reuse mutable observations, or convert a tool fault into a decision',async()=>{
  let checks=0;
  const prior=structuredClone(r);
  const monitor=async(d:any,t:any,o:any)=>{
    assert.deepEqual([...o.blockedMetrics].sort(),['price','promotion_active']);
    assert.throws(()=>t.queryMetric('price'));
    const rows=t.queryMetric('stock_on_hand');
    assert.equal(rows.filter((x:any)=>x.status==='ok').length,28);
    rows[0].value=-1;
    checks++;
    return diagnoseWithTools(d,t,o);
  };
  const table=await simulateStock({...api,diagnoseWithTools:monitor},r);
  assert.equal(table.actions[63],'stockout');
  assert.equal(checks,64);
  assert.deepEqual(r,prior);
  const fail=async(d:any,t:any,o:any)=>diagnoseWithTools(d,{...t,queryMetric(m:unknown){
    if(m==='stock_on_hand')throw Error('broken');return t.queryMetric(m);
  }},o);
  await assert.rejects(()=>simulateStock({...api,diagnoseWithTools:fail},r));
  await assert.rejects(()=>simulateStock(api,{...r,outcome:'normal'}));
});
