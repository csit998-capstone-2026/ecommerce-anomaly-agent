import assert from 'node:assert/strict';
import {once} from 'node:events';
import {test,before,after,type TestContext} from 'node:test';
import {chromium,type Browser} from 'playwright-core';
import {createAppServer,type RunStoreOptions} from '../src/server.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser?.close()});

async function workbench(t:TestContext, options:RunStoreOptions={}) {
  const server=createAppServer(options);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  assert.ok(address&&typeof address!=='string');
  const base='http://127.0.0.1:'+address.port;
  const page=await browser.newPage({reducedMotion:'reduce'});
  const failures:string[]=[];
  page.on('pageerror',e=>failures.push(e.message));
  t.after(async()=>{
    await page.close();
    server.closeAllConnections();server.close();
    assert.deepEqual(failures,[]);
  });
  page.setDefaultTimeout(5000);
  await page.goto(base+'/#workbench');
  await page.locator('#api-status:not(.loading)').waitFor();
  return {page,base};
}

test('R7: lost POST response retries the same intention and a deliberate new run changes keys',async t=>{
  const {page,base}=await workbench(t);
  const calls:Record<string,string>[]=[];
  await page.route('**/api/runs',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    calls.push(route.request().headers());
    if(calls.length!==1)return route.continue();
    await route.fetch();
    await route.abort('failed');
  });
  await page.click('#demo-run');
  await page.waitForSelector('#run-error');
  assert.ok(calls[0]!['idempotency-key']);
  assert.match(calls[0]!['x-input-version']!,/^[a-f0-9]{64}$/);
  assert.match(await page.innerText('#run-button'),/重试/);
  await page.click('#run-button');
  await page.waitForSelector('#report-link:visible');
  assert.equal(calls[1]!['idempotency-key'],calls[0]!['idempotency-key']);
  assert.equal((await (await fetch(base+'/api/runs')).json()).count,1);
  const oldHref=await page.getAttribute('#report-link','href');
  await page.click('#run-button');
  await page.waitForSelector('#report-link:visible');
  assert.notEqual(calls[2]!['idempotency-key'],calls[0]!['idempotency-key']);
  assert.notEqual(await page.getAttribute('#report-link','href'),oldHref);
  assert.equal((await (await fetch(base+'/api/runs')).json()).count,2);
});

test('R4/R5: cancel a running diagnosis, keep downloads hidden and inspect aggregate activity',async t=>{
  const stop=Promise.withResolvers<void>();t.after(()=>stop.resolve());
  const {page}=await workbench(t,{diagnose:async(c,a,o)=>{
    await stop.promise;return diagnoseWithTools(c,a,o);
  }});
  await page.click('#demo-run');
  await page.waitForSelector('#run-cancel:visible');
  await page.click('#run-cancel');
  await page.locator('#run-status').filter({hasText:'已取消'}).waitFor();
  assert.equal(await page.isVisible('#report-link'),false);
  assert.equal(await page.isVisible('#run-cancel'),false);
  assert.equal(await page.isEnabled('#run-button'),true);
  stop.resolve();
  await page.click('#operations summary');
  await page.locator('#operations-stats').filter({hasText:/已取消\s*1/}).waitFor();
  assert.doesNotMatch(await page.innerText('#operations-stats'),/run-[a-z0-9]/);
});

test('R7: preflight mismatch requires another validation, not a duplicate submit',async t=>{
  const {page}=await workbench(t);
  await page.route('**/api/runs',route=>route.request().method()==='POST'?
    route.fulfill({status:412,json:{error:'Input changed',code:'INPUT_CHANGED'}}):route.continue());
  await page.click('#demo-run');
  await page.waitForSelector('#run-error');
  assert.equal(await page.isDisabled('#run-button'),true);
  assert.match(await page.innerText('#run-error'),/预检/);
  assert.equal(await page.isEnabled('#validate-button'),true);
});

test('R7: concurrent refresh cannot regress a finished report to running, or attach an unrelated response',async t=>{
  const {page}=await workbench(t);
  await page.click('#demo-run');
  await page.waitForSelector('#report-link:visible');
  const url=(await page.getAttribute('#report-link','href'))!.replace('/report','');
  const path='**'+url;
  const entered=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
  t.after(()=>release.resolve());
  await page.route(path,async route=>{
    const original=await (await route.fetch()).json();
    entered.resolve();await release.promise;
    await route.fulfill({json:{...original,status:'running'}});
  },{times:1});
  await page.click('#run-refresh');await entered.promise;
  await Promise.all([page.waitForResponse(r=>r.url().endsWith(url)),page.click('#run-refresh')]);
  const previous=page.waitForResponse(r=>r.url().endsWith(url));release.resolve();await previous;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.isVisible('#report-link'),true);
  await page.route(path,async route=>{
    const original=await (await route.fetch()).json();
    original.dashboard.run.skuId='WRONG';
    await route.fulfill({json:original});
  },{times:1});
  await page.click('#run-refresh');
  await page.locator('#run-error').filter({hasText:/不一致/}).waitFor();
  assert.equal(await page.isVisible('#report-link'),false);
  assert.equal(await page.isVisible('#result-overview'),false);
});

test('R7: a delayed history response cannot erase newer records',async t=>{
  const {page}=await workbench(t);
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  t.after(()=>release.resolve());
  await page.route('**/api/runs',async route=>{
    entered.resolve();await release.promise;
    await route.fulfill({json:{runs:[],count:0,maxRecords:20}});
  },{times:1});
  await page.click('#history-refresh');await entered.promise;
  await page.click('#demo-run');
  await page.waitForSelector('#report-link:visible');
  await page.waitForSelector('#run-history [data-run-id]');
  const late=page.waitForResponse(r=>r.url().endsWith('/api/runs')&&r.request().method()==='GET');
  release.resolve();await late;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.locator('#run-history [data-run-id]').count(),1);
});
