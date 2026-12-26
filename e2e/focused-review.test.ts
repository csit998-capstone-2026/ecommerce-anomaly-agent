import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import {start} from './operator-service.ts';

const api='/api/evaluations/focused-questions';
test('R96: immutable aggregates only, no user question overrides and no diagnosis',async t=>{
  const {call}=await start(t);
  const preview=await call(api);
  assert.equal(preview.status,200);
  assert.equal(preview.data.summary.conditions.length,10);
  assert.equal((await call(api+'?q=other')).status,400);
  assert.ok([404,405].includes((await call(api,{})).status));
  const stats=(await call('/api/operations')).data;
  assert.equal(stats.counts.accepted,0);
  assert.equal(stats.adapters.calls,0);
});
test('R97–99: inspect all ten conditions by keyboard on mobile, retain selections and export the visible comparison',async t=>{
  const {base}=await start(t);
  const browser=await chromium.launch(); t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:350,height:810},acceptDownloads:true,reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  let reads=0;
  const errors:string[]=[];
  page.on('request',r=>{if(r.url().endsWith(api))reads++});
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/#experiments');
  const summary=page.locator('#focus-review summary');
  await summary.waitFor();
  assert.equal(reads,0);
  await summary.press('Enter');
  await page.waitForSelector('#focus-budget');
  const panel=page.locator('#focus-lab');
  assert.match(await panel.innerText(),/288.*14.*4,032/s);
  assert.equal(await page.inputValue('#focus-cap'),'2');
  assert.equal(await page.inputValue('#focus-budget'),'128');
  assert.match(await page.innerText('#focus-effect'),/覆盖.*61.*正反.*61/s);
  assert.match(await page.innerText('#focus-effect'),/少|退步/);
  for(const cap of [2,4])for(const budget of [16,32,64,128,512]){
    await page.selectOption('#focus-cap',String(cap));
    await page.selectOption('#focus-budget',String(budget));
    const text=await panel.innerText();
    assert.doesNotMatch(text,/undefined|NaN|Infinity/);
    assert.match(text,/合成.*回归/);
    assert.equal(await panel.locator('tbody tr').count(),3);
    if(budget<=32)assert.match(text,/无适用题/);
    if(cap===4&&budget>=128)assert.match(text,/480/);
    assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth+1),cap+' @ '+budget);
    assert.ok(await panel.locator('.study-table').evaluate(el=>el.scrollWidth<=el.clientWidth+1&&
      [...el.querySelectorAll('tbody td')].every(td=>td.getBoundingClientRect().right<=el.getBoundingClientRect().right+1)),
      'All columns, including counterevidence and unsupported answers, fit without hidden horizontal scrolling');
  }
  for(const width of [320,480,640,744,814,952,1010,1100,1280]){
    await page.setViewportSize({width,height:810});
    assert.ok(await panel.locator('.study-table').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'table at '+width);
  }
  await summary.press('Enter');await summary.press('Enter');
  assert.equal(await page.inputValue('#focus-cap'),'4');
  assert.equal(await page.inputValue('#focus-budget'),'512');
  assert.equal(reads,1);
  const dl=page.waitForEvent('download');
  await page.click('#focus-csv');
  const file=await dl;
  assert.equal(file.suggestedFilename(),'evidence-512-4.csv');
  const lines=(await readFile(await file.path(),'utf8')).trim().split(/\r?\n/);
  assert.equal(lines.length,4);
  assert.match(lines[0],/可见.*正反/);
  assert.match(lines[3],/512,4,.*3189/);
  assert.deepEqual(errors,[]);
});
test('R98: missing result has no stale display. Closing and reopening retries verification',async t=>{
  const {base}=await start(t);
  const browser=await chromium.launch(); t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(4800);
  await page.route('**'+api,r=>r.fulfill({status:409,json:{error:'file failure'}}),{times:1});
  await page.goto(base+'/#experiments');
  const summary=page.locator('#focus-review summary');
  await summary.click();
  await page.locator('#focus-lab').getByText(/核验.*重新展开/).waitFor();
  assert.equal(await page.locator('#focus-csv').count(),0);
  await summary.click();await summary.click();
  await page.waitForSelector('#focus-effect');
});
