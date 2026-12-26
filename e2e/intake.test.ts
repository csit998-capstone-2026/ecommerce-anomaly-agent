import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';

test('R26: bad rows do not take a key or create a job, and errors do not include business data',async t=>{
  const {call,submit,finished}=await start(t);
  const good=(await call('/api/datasets/examples/gap')).data;
  const input=structuredClone(good);
  input.observations[7].skuId='private-name';
  for(const path of ['/api/datasets/validate','/api/runs','/api/diagnose-dataset']){
    const invalid=await call(path,input,{'Idempotency-Key':'safe'});
    assert.equal(invalid.status,400,path);
    assert.deepEqual(invalid.data.issue,{row:8,field:'skuId',code:'scope'});
    assert.equal(invalid.data.error,'Invalid business dataset');
    assert.doesNotMatch(JSON.stringify(invalid.data),/private-name|observationId|T00:/);
    assert.ok(invalid.headers.get('x-request-id'));
  }
  assert.equal((await call('/api/operations')).data.counts.accepted,0);
  const run=await submit('safe',good);
  assert.equal((await finished(run.data.statusUrl)).status,'completed');
});

test('R27: an operator can locate a bad row, download safe missing ranges, then submit a corrected export',async t=>{
  const {base,call}=await start(t);
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce',acceptDownloads:true});
  page.setDefaultTimeout(5000);
  await page.goto(base+'/#workbench');
  const invalid=(await call('/api/datasets/examples/gap')).data;
  const input=structuredClone(invalid);
  invalid.observations[6].skuId='private-code';
  const load=async(data:unknown)=>page.setInputFiles('#dataset-file',{name:'report.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(data))});
  await load(invalid);
  await page.waitForSelector('#validation-summary.error');
  assert.match(await page.innerText('#validation-summary'),/第 7 条.*商品/);
  assert.doesNotMatch(await page.innerText('#validation-summary'),/private-code/);
  assert.equal(await page.isEnabled('#run-button'),false);
  await load(input);
  await page.waitForSelector('#repair-rows summary');
  assert.match(await page.innerText('#validation-metrics'),/可用天数/);
  await page.click('#repair-rows summary');
  assert.deepEqual(await page.locator('#repair-rows li').allTextContents(),['价格 · 缺失观察期　2024-11-04（1 天）']);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#repair-export')]);
  const chunks:Buffer[]=[];
  for await(const chunk of await download.createReadStream())chunks.push(chunk);
  const csv=Buffer.concat(chunks).toString();
  assert.match(csv,/价格,观察期,2024-11-04,2024-11-04,1,缺失/);
  assert.ok(!csv.includes(input.diagnosisCase.skuId));
  assert.doesNotMatch(csv,/observationId|sourceUpdatedAt/);
  await download.delete();
  const exact=(await call('/api/datasets/examples/steady')).data;
  await load(exact);
  await page.waitForSelector('#validation-summary.success');
  assert.equal(await page.locator('#repair-rows').count(),0);
  assert.equal(await page.isEnabled('#run-button'),true);
  await page.click('#run-button');
  await page.waitForSelector('#result-overview[data-outcome="normal"]');
});
