import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';

test('R33: only fixed public data can be loaded, and all eligible cases have a matching review entry',async t=>{
  const {call}=await start(t);
  const response=await call('/api/evaluations/sensitivity');
  assert.equal(response.status,200);
  const {public:sample,thresholds}=response.data;
  assert.equal(sample.rows.length,60);
  assert.equal(sample.summary.sensitive,26);
  assert.equal(sample.summary.sensitiveTriggered,11);
  assert.equal(sample.summary.checked,2823);
  assert.equal(thresholds.currentMismatches,0);
  assert.equal(thresholds.previousMismatches,3550);
  assert.match(sample.source,/10\.24432\/C5BW33/);
  assert.doesNotMatch(JSON.stringify(response.data),/observationId|actualValue|caseId|sourceUpdatedAt|\.ts"/);
  const fixed=(await call('/api/datasets/uci-example')).data;
  assert.deepEqual((await call('/api/datasets/uci/23203')).data,fixed);
  for(const row of sample.rows){
    const replay=await call('/api/datasets/uci/'+row.id);
    assert.equal(replay.status,200);
    assert.equal(replay.data.diagnosisCase.skuId,row.id);
    assert.equal(replay.data.observations.length,56);
    assert.ok(replay.data.observations.every((r:any)=>r.skuId===row.id&&r.metric==='units_sold'));
    assert.equal(replay.data.synthetic,false);
    assert.doesNotMatch(JSON.stringify(replay.data),/flipCount|sensitivity|verification|ranking|thresholds|referenceIds|triggered/);
  }
  assert.equal((await call('/api/runs')).data.count,0);
  for(const url of ['/api/evaluations/sensitivity','/api/datasets/uci/23203']){
    assert.equal((await call(url+'?sku=other')).status,400);
    assert.equal((await call(url,{})).status,405);
  }
  assert.equal((await call('/api/datasets/uci/00000')).status,404);
});

test('R34-R36: filter historical inputs and run a selected SKU through the normal pipeline, preserving an existing draft',async t=>{
  const {base,call}=await start(t);
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce',acceptDownloads:true});
  const audit:string[]=[];
  page.on('request',r=>{if(r.url().includes('/sensitivity')||r.url().includes('/datasets/uci/')||r.method()==='POST')
    audit.push(new URL(r.url()).pathname)});
  page.setDefaultTimeout(6000);
  await page.goto(base+'/#assistant');
  await page.waitForSelector('#api-status:not(.loading)');
  assert.deepEqual(audit,[]);
  await page.click('[data-view=experiments]');
  // The route starts hidden until hashchange. Pressing a hidden summary sends Enter to the body.
  const summary=page.locator('#public-replay summary');
  await summary.waitFor({state:'visible'});
  await summary.press('Enter',{timeout:3500});
  await page.waitForSelector('#public-replay[open]');
  await page.waitForSelector('#public-sku');
  assert.equal(await page.locator('#public-sku option').count(),11);
  await page.selectOption('#public-filter','all');
  assert.equal(await page.locator('#public-sku option').count(),60);
  await page.selectOption('#public-sku','20724');
  assert.match(await page.innerText('#public-result'),/12.*47|47.*12/);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.click('#open-public');
  await page.waitForSelector('#sensitivity[data-level="sensitive"]');
  assert.equal(await page.innerText('#scope-sku'),'20724');
  assert.deepEqual(audit,['/api/evaluations/sensitivity','/api/datasets/uci/20724','/api/datasets/validate','/api/runs']);
  await page.click('#sensitivity summary');
  assert.match(await page.innerText('#sensitivity'),/47 次.*12 次/);
  const first=(await call('/api/runs')).data.runs[0].runId;
  const input=page.locator('#csv-import-form input[type="text"]').first();
  await input.evaluate((el:any)=>{el.value='local note';el.dispatchEvent(new Event('input',{bubbles:true}))});
  await page.click('[data-view=experiments]');
  await page.selectOption('#public-sku','23203');
  await page.click('#open-public');
  await page.waitForSelector('#public-message:text("保留")');
  assert.equal(await input.inputValue(),'local note');
  const [file]=await Promise.all([page.waitForEvent('download'),page.click('#download-public')]);
  const buffers=[];
  for await(const chunk of await file.createReadStream())buffers.push(chunk);
  const record=JSON.parse(Buffer.concat(buffers).toString());
  await file.delete();
  assert.equal(record.diagnosisCase.skuId,'23203');
  assert.equal(record.synthetic,false);
  const history=await call('/api/runs');
  assert.equal(history.data.count,1);
  assert.equal(history.data.runs[0].runId,first);
});
