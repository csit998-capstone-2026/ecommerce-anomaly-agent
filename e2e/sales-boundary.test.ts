import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';

test('R31: actual daily UCI aggregates, repeated omission counts and dates agree across report, chat and print',async t=>{
  const {call,base,submit,finished}=await start(t);
  const data=(await call('/api/datasets/uci-example')).data;
  const run=await finished((await submit('real-history',data)).data.statusUrl);
  const sync=(await call('/api/diagnose-dataset',data)).data;
  const d=run.report.sensitivity;
  assert.equal(d.level,'sensitive');
  assert.equal(d.triggered,true);
  assert.equal(d.checked,48);
  assert.equal(d.flipCount,11);
  assert.equal(d.changeNeeded,66);
  assert.equal(d.examples.length,3);
  for(const same of [run.dashboard.run.sensitivity,sync.report.sensitivity,sync.dashboard.run.sensitivity])
    assert.deepEqual(same,d);
  const {answer,referenceIds}=(await call('/api/assistant/messages',{runId:run.runId,message:'异常判断有多稳定？'})).data;
  assert.deepEqual(referenceIds,[]);
  assert.match(answer,/48 次.*11 次/);
  assert.ok(answer.includes(d.examples[0].date));
  assert.doesNotMatch(answer,/概率|主因是/);
  const brief=await (await fetch(base+'/api/runs/'+run.runId+'/brief')).text();
  assert.ok(brief.includes(d.headline));
  assert.equal((await call('/api/operations')).data.counts.accepted,1);
});

test('R31: a tiny movement under ten percent does not round up to a contradictory threshold verdict',async t=>{
  const {call,base,submit,finished}=await start(t);
  const sample=(await call('/api/datasets/example')).data;
  const {baselineWindow}=sample.diagnosisCase;
  sample.observations=sample.observations.filter((r:any)=>r.metric==='units_sold');
  for(const r of sample.observations)r.value=r.observedDate<=baselineWindow.end?10000:9001;
  const run=await finished((await submit('below',sample)).data.statusUrl);
  assert.equal(run.outcome,'normal');
  const d=run.report.sensitivity;
  assert.equal(d.changeNeeded,-7);
  assert.equal(d.triggered,false);
  assert.match(d.displayPercent,/9\.99%|不足 10%/);
  const ask=(await call('/api/assistant/messages',{runId:run.runId,message:'销量下降了多少？'})).data;
  assert.match(ask.answer,/9\.99%|不足 10%/);
  const printable=await (await fetch(base+'/api/runs/'+run.runId+'/brief')).text();
  assert.ok(printable.includes(d.displayPercent));
  for(const r of sample.observations)r.value=0;
  const empty=await finished((await submit('zero',sample)).data.statusUrl);
  assert.equal(empty.report.sensitivity,null);
  const unavailable=(await call('/api/assistant/messages',{runId:empty.runId,message:'异常判断有多稳定？'})).data;
  assert.match(unavailable.answer,/无法比较|无法复核|不能比较/);
});

test('R31: operator can inspect the three most influential days and ask without issuing new reads',async t=>{
  const {base,call}=await start(t);
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  await page.goto(base+'/#workbench');
  await page.selectOption('#demo-sample','uci');
  await page.click('#demo-run');
  await page.waitForSelector('#sensitivity[data-level="sensitive"]');
  assert.match(await page.innerText('#sensitivity summary'),/11 次|单日/);
  await page.click('#sensitivity summary');
  assert.match(await page.innerText('#sensitivity'),/48 次.*11 次/);
  assert.match(await page.innerText('#sensitivity'),/66 件/);
  assert.equal(await page.locator('#sensitivity li').count(),3);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  const before=(await call('/api/operations')).data.adapters.calls;
  await page.click('#result-ask');
  await page.click('[data-question="异常判断有多稳定？"]');
  await page.waitForSelector('#assistant-messages :text("11 次")');
  assert.equal((await call('/api/operations')).data.adapters.calls,before);
  await page.click('[data-view="workbench"]');
  await page.selectOption('#demo-sample','steady');
  await page.click('#demo-run');
  await page.waitForSelector('#sensitivity[data-level="stable"]');
  assert.equal(await page.locator('#sensitivity li').count(),0);
});
