import {test,before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser} from 'playwright-core';
import {start} from './operator-service.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser?.close()});

async function loadGap(t:TestContext){
  const {call,base}=await start(t);
  const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])});
  page.setDefaultTimeout(7000);
  await page.goto(base+'/#workbench');
  await page.selectOption('#demo-sample','gap');
  await page.click('#demo-run');
  await page.waitForSelector('#result-overview[data-outcome="uncertain"]');
  await page.click('#supplement-form summary',{timeout:3000});
  return {page,call};
}

test('R18: intentional guided review, immutable results, linked history and mobile form',async t=>{
  const {page,call}=await loadGap(t);
  const field=page.locator('input[data-metric="price"][data-day="2024-11-04"]');
  assert.equal(await field.inputValue(),'');
  assert.ok(!await page.isVisible('#revision-confirm'));
  assert.match(await page.innerText('#supplement-form'),/起跌日/);
  await page.click('#fill-demo');
  assert.equal(await field.inputValue(),'415');
  await page.click('#revision-preview');
  await page.waitForSelector('#revision-confirm:visible');
  assert.match(await page.innerText('#revision-proposal'),/415/);
  assert.equal((await call('/api/runs')).data.count,1);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await field.fill('518');
  assert.ok(!await page.isVisible('#revision-confirm'));
  await field.fill('415');
  await page.click('#revision-preview');
  await page.click('#revision-confirm');
  await page.waitForSelector('#result-overview[data-outcome="investigate"]');
  assert.match(await page.innerText('#revision-summary'),/暂不归因.*有优先排查方向/);
  assert.equal(await page.isVisible('#supplement-form'),false);
  await page.waitForSelector('#run-history :text("补查复核 1")');
  const child=await page.getAttribute('#result-download','href');
  await page.click('#revision-parent');
  await page.waitForSelector('#result-overview[data-outcome="uncertain"]');
  assert.equal(await page.isVisible('#supplement-form'),false);
  await page.click('#revision-next');
  await page.waitForSelector('#result-overview[data-outcome="investigate"]');
  assert.equal(await page.getAttribute('#result-download','href'),child);
  assert.equal((await call('/api/runs')).data.count,2);
  await page.click('#result-ask');
  assert.match(await page.innerText('#assistant-scope'),/补查复核 1/);
  await page.click('[data-question="补查后结论有什么变化？"]');
  await page.waitForSelector('#assistant-messages :text("第 1 次")');
  assert.match(await page.innerText('#assistant-messages'),/暂不归因.*有优先排查方向/);
  await page.click('[data-view="workbench"]');
  await page.click('#operations summary');
  await page.waitForSelector('#operations-load:text("复核提交 1 次")');
});

test('R18: edit while preview is in flight then simulate a lost receipt, retry once without a second execution',async t=>{
  const {page,call}=await loadGap(t);
  const pending=Promise.withResolvers<void>();
  const wait=Promise.withResolvers<void>();
  const sent=Promise.withResolvers<void>();
  t.after(()=>wait.resolve());
  await page.route('**/supplements/preview',async route=>{
    const response=await route.fetch();
    pending.resolve();
    await wait.promise;
    await route.fulfill({response});
    sent.resolve();
  },{times:1});
  await page.click('#fill-demo');
  await page.click('#revision-preview');
  await pending.promise;
  await page.fill('#supplement-source','核对数据');
  wait.resolve();
  await sent.promise;
  await page.click('#revision-preview');
  const calls:string[]=[],lookup:string[]=[];
  await page.route('**/api/runs/receipt',async route=>{
    lookup.push(route.request().headers()['idempotency-key']!);
    await route.continue();
  });
  await page.route('**/supplements',async route=>{
    calls.push(route.request().headers()['idempotency-key']!);
    if(calls.length>1)return route.continue();
    await route.fetch();
    await route.abort('failed');
  });
  await page.click('#revision-confirm');
  await page.waitForSelector('#revision-feedback[data-state="error"]');
  await page.click('#revision-confirm');
  await page.waitForSelector('#revision-summary');
  assert.equal(calls.length,1);
  assert.ok(calls[0]);
  assert.deepEqual(lookup,calls);
  const data=(await call('/api/operations')).data;
  assert.equal(data.counts.accepted,2);
  assert.equal(data.counts.revisions,1);
  assert.equal(data.counts.replayed,0);
  assert.equal(data.receipts.found,1);
});

test('R18: submitting a different case prevents late proposal rendering over that case',async t=>{
  const {page,call}=await loadGap(t);
  const requested=Promise.withResolvers<void>();
  const wait=Promise.withResolvers<void>();
  const sent=Promise.withResolvers<void>();
  t.after(()=>wait.resolve());
  await page.route('**/supplements/preview',async route=>{
    const response=await route.fetch();
    requested.resolve();
    await wait.promise;
    await route.fulfill({response});
    sent.resolve();
  });
  await page.click('#fill-demo');
  await page.click('#revision-preview');
  await requested.promise;
  await page.selectOption('#demo-sample','steady');
  await page.click('#demo-run');
  await page.waitForSelector('#result-overview[data-outcome="normal"]');
  wait.resolve();
  await sent.promise;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.isVisible('#revision-confirm'),false);
  assert.equal(await page.isVisible('#revision-summary'),false);
  assert.equal((await call('/api/runs')).data.count,2);
});
