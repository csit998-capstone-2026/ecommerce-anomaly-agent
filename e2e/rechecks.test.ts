import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {casesFor} from '../scripts/market/generate.ts';
import {start} from './operator-service.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {matchesRun} from '../web/runtime-ui.js';
import {localTokenizer} from '../src/experiments/replay.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {buildDashboard} from '../src/server.ts';
import {createJsonReadOnlyTools} from '../src/data/json-tools.ts';

const data=casesFor('confirmation',4)[10]!.input;
const version='f0e2cd884123db7dc336e24ec45ea03565abc88fc078d69cd6de646dfe80bbf5';
test('R462–463: a valid repeated metric is bound to successful results, including order, limit and repair count',async t=>{
  const {submit,finished}=await start(t,{contextTokenCounter:await localTokenizer()});
  assert.equal(versionOf(data),version);
  const run=await finished((await submit('repeat',data,version)).data.statusUrl);
  const checks=(r:any)=>matchesRun(run.runId,r,version);
  assert.deepEqual(run.report.queriedMetrics,['units_sold','visitors','stock_on_hand','paid_orders','visitors','paid_orders']);
  assert.equal(new Set(run.report.observations.map((o:any)=>o.observationId)).size,112);
  assert.ok(checks(run));
  const wrong:Record<string,(r:any)=>void>={
    count:r=>r.queriedMetrics.push('price'),
    order:r=>r.queriedMetrics.reverse(),
    event:r=>r.trace.find((x:any)=>x.kind==='tool_result').metric='price',
    phase:r=>r.trace.at(-1).kind='verify',
    step:r=>r.trace[1].step=1,
    repairs:r=>r.repairRounds++,
    invalid:r=>r.trace[0]=null,
    extra:r=>{
      r.queriedMetrics.push('paid_orders');
      r.trace.splice(-2,0,{kind:'tool_result',detail:'third',metric:'paid_orders'});
      r.trace.forEach((e:any,i:number)=>e.step=i+1);
    },
  };
  for(const [name,change] of Object.entries(wrong)){
    const copy=structuredClone(run);
    const {report,dashboard}=copy;
    change(report);dashboard.run.queriedMetrics=structuredClone(report.queriedMetrics);
    dashboard.trace=structuredClone(report.trace);
    dashboard.run.queryCount=report.queriedMetrics.length;
    dashboard.run.repairRounds=report.repairRounds;
    assert.equal(checks(copy),false,name);
  }
});
test('R464–465: a 4-metric, 6-read report remains inspectable, with two explicit rechecks and no duplicated rows',async t=>{
  const {base,call}=await start(t,{contextTokenCounter:await localTokenizer()});
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:320,height:762},reducedMotion:'reduce'});p.setDefaultTimeout(6500);
  await p.goto(base+'/#workbench');
  await p.locator('#dataset-file:enabled').setInputFiles({name:'daily.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(data))});
  await p.click('#run-button:enabled');
  await p.waitForSelector('#report-link:visible,#run-error:visible');
  assert.ok(await p.isVisible('#report-link'));
  const url=(await p.getAttribute('#report-link','href'))!;
  const report=(await call(url)).data;
  assert.equal(report.inputVersion,version);assert.equal(report.queriedMetrics.length,6);
  const module=p.locator('#module-path button');
  await module.nth(2).press('Enter');
  assert.match(await p.innerText('#path-detail'),/完成 6 次.*4 种.*复查 2 次/);
  await module.last().press('Enter');
  const message=await p.innerText('#path-detail');
  assert.match(message,/补查.*库存.*支付订单.*复查.*访客.*支付订单/);
  assert.doesNotMatch(message,/已按新证据/);
  await p.click('#read-trail summary');assert.equal(await p.locator('#read-trail li').count(),6);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  assert.equal((await call('/api/operations')).data.adapters.calls,6);
});

test('R463/465: failed final follow-up must be explicitly marked and may never count as a successful result',async()=>{
  const tools=createJsonReadOnlyTools(data);
  const original=await diagnoseWithTools(data.diagnosisCase,{...tools,queryMetric(m){
    if(m==='stock_on_hand')throw Error('unavailable');
    return tools.queryMetric(m);
  }},{maxRepairRounds:0});
  assert.equal(original.verification.status,'insufficient');
  assert.deepEqual(original.queriedMetrics,['units_sold','visitors']);
  const board=buildDashboard(original);
  const runId='run-12345678-1234-4567-8901-123456789abc';
  const run=JSON.parse(JSON.stringify({runId,status:'completed',inputVersion:version,...data.diagnosisCase,
    outcome:board.run.outcome,dashboard:board,report:{...original,...board.run,runId,inputVersion:version}}));
  assert.ok(matchesRun(runId,run,version));
  // Rebuild display hints as though the read really succeeded with an empty batch.
  // A mismatched "not queried" hint must not be the reason for isolation.
  run.report.queriedMetrics.push('stock_on_hand');
  run.report.queryCount++;
  run.dashboard=JSON.parse(JSON.stringify(buildDashboard(run.report)));
  Object.assign(run.report,structuredClone(run.dashboard.run));
  assert.equal(matchesRun(runId,run,version),false);
});
