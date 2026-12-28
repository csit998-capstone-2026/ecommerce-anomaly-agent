import assert from 'node:assert/strict';
import {test,before,after,type TestContext} from 'node:test';
import {chromium,type Browser,type Page} from 'playwright-core';
import {start} from './operator-service.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser?.close()});
const file='data/mock-v1/files/examples/sample-02.json';
async function work(t:TestContext,base:string,width=1170){
  const page=await browser.newPage({reducedMotion:'reduce',viewport:{width,height:840}});
  page.setDefaultTimeout(5600);
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])});
  await page.goto(base+'/#workbench');
  await page.locator('#dataset-file:enabled').waitFor({state:'attached'});
  await importFile(page);
  return page;
}
async function importFile(page:Page){
  await page.setInputFiles('#dataset-file',file);
  await page.waitForSelector('#run-button:enabled');
  assert.equal(await page.isVisible('#reuse-preference'),true);
  assert.equal(await page.isChecked('#reuse-existing'),true);
}
const report=async(page:Page)=>{
  await page.waitForSelector('#report-link:visible');
  return page.getAttribute('#report-link','href');
};
test('R104: real two-window join, continue after the shared warning, report reuse and intentional rerun',async t=>{
  const wait=Promise.withResolvers<void>();t.after(()=>wait.resolve());
  let runs=0;
  const {base,call}=await start(t,{diagnose:async(c,a,o)=>{
    runs++;await wait.promise;
    return diagnoseWithTools(c,a,o);
  }});
  const [a,b]=await Promise.all([work(t,base),work(t,base,350)]);
  await a.click('#run-button');await a.waitForSelector('#run-cancel:visible');
  await b.click('#run-button');await b.waitForSelector('#run-cancel:visible');
  assert.match(await b.innerText('#reuse-note'),/加入.*诊断/);
  assert.equal(runs,1);
  await a.click('#run-cancel');
  await a.waitForSelector('#shared-cancel:visible');
  assert.match(await a.innerText('#shared-cancel'),/其他.*窗口|其他.*提交/);
  await a.click('#shared-keep');
  assert.equal(await a.isVisible('#shared-cancel'),false);
  assert.equal((await call('/api/operations')).data.counts.cancelled,0);
  wait.resolve();
  const first=await report(a);
  assert.equal(await report(b),first);
  await importFile(b);
  await b.click('#run-button');
  assert.equal(await report(b),first);
  assert.match(await b.innerText('#reuse-note'),/同版报告/);
  assert.equal(runs,1);
  assert.equal(await b.isVisible('#reuse-preference'),false);
  await b.click('#operations summary');
  await b.locator('#operations-load').filter({hasText:/加入在途诊断 1 .*复用同版报告 1/}).waitFor();
  assert.ok(await b.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
  await b.click('#run-button');
  const next=await report(b);
  assert.notEqual(next,first);
  assert.equal(runs,2);
  assert.equal(await b.isVisible('#reuse-note'),false);
  await importFile(a);
  await a.uncheck('#reuse-existing');
  await a.click('#run-button');
  assert.notEqual(await report(a),next);
  assert.equal(runs,3);
});
test('R104: an unresolved receipt takes priority over another choice after reloading the same file',async t=>{
  const {base,call}=await start(t);
  const a=await work(t,base);
  await a.route('**/api/runs',async route=>{
    if(route.request().method()==='GET')return route.continue();
    await route.fetch();await route.abort('failed');
  });
  await a.click('#run-button');
  await a.waitForSelector('#pending-receipts:visible');
  await a.reload();
  await a.locator('#dataset-file:enabled').waitFor({state:'attached'});
  await a.setInputFiles('#dataset-file',file);
  await a.waitForSelector('#run-button:enabled');
  assert.equal(await a.isVisible('#reuse-preference'),false);
  assert.match(await a.innerText('#submit-scope'),/回执|原提交/);
  await a.click('#pending-receipts summary');
  await a.click('[data-ignore-receipt]');await a.click('[data-confirm-ignore]');
  assert.equal(await a.isVisible('#reuse-preference'),true);
  assert.doesNotMatch(await a.innerText('#submit-scope'),/回执|原提交/);
  assert.equal((await call('/api/operations')).data.counts.accepted,1);
});
test('R103/R104: shared cancellation is scoped to the displayed job. Switching data clears the confirmation',async t=>{
  const wait=Promise.withResolvers<void>();t.after(()=>wait.resolve());
  const {base,call}=await start(t,{diagnose:async(c,a,o)=>{await wait.promise;return diagnoseWithTools(c,a,o)}});
  const [a,b]=await Promise.all([work(t,base,340),work(t,base)]);
  await Promise.all([a.click('#run-button'),b.click('#run-button')]);
  for(const p of [a,b])await p.waitForSelector('#run-cancel:visible');
  await a.click('#run-cancel');await a.waitForSelector('#shared-cancel:visible');
  assert.ok(await a.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
  await a.setInputFiles('#dataset-file','data/mock-v1/files/examples/sample-01.json');
  await a.waitForSelector('#run-button:enabled');
  assert.equal(await a.isVisible('#shared-cancel'),false);
  assert.equal((await call('/api/operations')).data.counts.cancelled,0);
  await b.click('#run-cancel');await b.waitForSelector('#shared-cancel:visible');
  await b.click('#shared-stop');
  await b.locator('#run-status').filter({hasText:'已取消'}).waitFor();
  assert.equal(await b.isVisible('#shared-cancel'),false);
  assert.equal(await b.isVisible('#report-link'),false);
  assert.equal((await call('/api/operations')).data.counts.cancelled,1);
  wait.resolve();
});
test('R104: an old confirmation cannot cancel a finished task or leak into another diagnosis',async t=>{
  const wait=Promise.withResolvers<void>();t.after(()=>wait.resolve());
  const {base,call}=await start(t,{diagnose:async(c,a,o)=>{await wait.promise;return diagnoseWithTools(c,a,o)}});
  const [a,b]=await Promise.all([work(t,base),work(t,base)]);
  await Promise.all([a.click('#run-button'),b.click('#run-button')]);
  for(const p of [a,b])await p.waitForSelector('#run-cancel:visible');
  await a.click('#run-cancel');await a.waitForSelector('#shared-cancel:visible');
  wait.resolve();
  await report(a);
  assert.equal(await a.isVisible('#shared-cancel'),false);
  assert.equal((await call('/api/operations')).data.counts.cancelled,0);
});
