import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright-core';
import { createAppServer } from '../src/server.ts';

const server = createAppServer();
let base: string;
let browser: Browser;
before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
});

test('samples expose only six synthetic input datasets, never a diagnosis or answer key', async () => {
  for (const id of ['01','02','03','04','05','06']) {
    const response = await fetch(base + '/api/datasets/samples/' + id);
    assert.equal(response.status, 200);
    const input = await response.json();
    assert.deepEqual(Object.keys(input).sort(), ['diagnosisCase', 'observations', 'provenance', 'synthetic']);
    assert.equal(input.synthetic, true);
    assert.ok(input.observations.length > 0);
  }
  for (const id of ['07','02?path=other','02.json','01%2f01']) {
    assert.ok((await fetch(base + '/api/datasets/samples/' + id)).status >= 400);
  }
  assert.equal((await fetch(base + '/api/datasets/samples/02', { method: 'POST' })).status, 405);
});

test('demo uses the real preflight, run and report, explains the evidence then abstains on a new SKU', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  t.after(() => page.close());
  const posts: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (req.method() === 'POST') posts.push(new URL(req.url()).pathname); });
  await page.goto(base + '/#workbench');
  assert.equal(await page.locator('#demo-run').isVisible(), true);
  await page.locator('#demo-run').click();
  await page.locator('#scope-sku').filter({ hasText: 'p-6e73ee6e' }).waitFor();
  assert.deepEqual(posts, ['/api/datasets/validate','/api/runs']);
  assert.equal(await page.locator('#module-path button').count(), 5);
  assert.match(await page.locator('#demo-verdict').innerText(), /流量下降.*缺货/);
  for (const [idx, pattern] of [/调度/, /Token/, /放行/, /排序/, /有访客但成交归零/].entries()) {
    await page.locator('#module-path button').nth(idx).click();
    assert.match(await page.locator('#path-detail').innerText(), pattern);
  }
  assert.match(await page.locator('#path-detail').innerText(), /库存/);
  await page.locator('#result-ask').click();
  await page.locator('[data-question="主要证据有哪些？"]').click();
  await page.locator('.assistant-references a').first().waitFor();
  await page.locator('[data-question="有没有反对证据？"]').click();
  await page.locator('.assistant-references').last().filter({hasText:'ev-stockout-2'}).waitFor();
  assert.doesNotMatch(await page.locator('.assistant-references').last().innerText(), /ev-traffic_decline/);
  await page.locator('[data-view="workbench"]').click();
  await page.locator('#demo-sample').selectOption('04');
  await page.locator('#demo-run').click();
  await page.locator('#scope-sku').filter({ hasText: 'p-edd4fbfa' }).waitFor();
  assert.equal(await page.locator('#source-list .source-item').filter({hasText:'14 条错误'}).count(),2);
  assert.doesNotMatch(await page.innerText('#source-list'), /14 条缺失/);
  assert.match(await page.locator('#demo-verdict').innerText(), /证据不足/);
  assert.doesNotMatch(await page.locator('#path-detail').innerText(), /缺货可能是后续/);
  assert.equal(await page.locator('.assistant-references').count(), 0);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
});

test('an out-of-model basket change can be demonstrated and cleared on the next run', async t => {
  const res=await fetch(base+'/api/datasets/basket-example');
  assert.equal(res.status,200);
  const data=await res.json();
  assert.deepEqual(Object.keys(data).sort(), ['diagnosisCase','observations','provenance','synthetic']);
  assert.equal(data.synthetic,true);
  assert.equal((await fetch(base+'/api/datasets/basket-example?case=J')).status,400);
  const page=await browser.newPage({viewport:{width:1280,height:720},reducedMotion:'reduce'});
  t.after(()=>page.close());
  page.setDefaultTimeout(5000);
  await page.goto(base+'/#workbench');
  await page.selectOption('#demo-sample','basket');
  await page.click('#demo-run');
  const note=page.locator('#order-check');
  await note.waitFor();
  assert.match(await note.innerText(),/8.*97.*97.*3.*1/);
  assert.match(await page.innerText('#demo-verdict'),/每单件数/);
  const causeCard=page.locator('#kpi-grid .kpi-card').nth(1);
  assert.equal(await causeCard.locator('.kpi-value').innerText(),'暂不归因');
  assert.match(await causeCard.locator('.kpi-note').innerText(),/转化下降.*未通过/);
  await page.selectOption('#demo-sample','02');
  await page.click('#demo-run');
  await page.locator('#scope-sku').filter({hasText:'p-6e73ee6e'}).waitFor();
  assert.ok(await note.isHidden());
  assert.equal(await note.textContent(),'');
});

test('public historical replay preserves gaps, provenance and the reason for withholding a cause', async t => {
  const res = await fetch(base+'/api/datasets/uci-example');
  assert.equal(res.status,200);
  const dataset = await res.json();
  assert.equal(dataset.synthetic,false);
  assert.ok(dataset.observations.every(r=>r.metric==='units_sold'));
  assert.equal((await fetch(base+'/api/datasets/uci-example?path=x')).status,400);
  const page = await browser.newPage({viewport:{width:1280,height:720},reducedMotion:'reduce'});
  t.after(()=>page.close());
  await page.goto(base+'/#workbench');
  await page.selectOption('#demo-sample','uci');
  assert.match(await page.innerText('#demo-label'),/公开交易/);
  await page.click('#demo-run');
  await page.locator('#scope-sku').filter({hasText:'23203'}).waitFor({timeout:5000});
  assert.match(await page.innerText('#kpi-grid'),/12.6%/);
  assert.match(await page.innerText('#demo-verdict'),/UCI.*证据不足/);
  assert.match(await page.innerText('#coverage-note'),/24\/28.*24\/28/);
  assert.match(await page.innerText('#coverage-note'),/缺日/);
  assert.equal(await page.locator('#trend-rows tr').count(),56);
  assert.equal(await page.locator('.chart-point').count(),48);
  assert.equal(await page.locator('.line-visitors').count(),0);
  assert.equal(await page.locator('#demo-verdict').getByText(/合成数据/).count(),0);
  for (const width of [1024,768,390,375,320]) {
    await page.setViewportSize({width,height:768});
    await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth+1,undefined,{timeout:2000});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1), 'overflow at '+width);
    assert.ok(await page.evaluate(()=>{
      const label=document.querySelector('#breadcrumb-current')!;
      const title=document.querySelector('.breadcrumb')!;
      const badge=document.querySelector('#api-status')!;
      return label.getClientRects().length===1&&label.getBoundingClientRect().width>0&&
        title.getBoundingClientRect().height<=badge.getBoundingClientRect().height&&
        title.getBoundingClientRect().right<=badge.getBoundingClientRect().left;
    }),'broken section name at '+width);
  }
});

test('a failed preflight never submits a demo and leaves the selector usable', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  let runs = 0;
  page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/api/runs')) runs++; });
  await page.route('**/api/datasets/validate', route => route.fulfill({ status: 400, json: { error: '测试错误' } }));
  await page.goto(base + '/#workbench');
  assert.equal(await page.locator('#demo-run').isVisible(), true);
  await page.locator('#demo-run').click();
  await page.locator('#demo-feedback').filter({ hasText: '预检失败' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#demo-run').isEnabled(), true);
  assert.equal(runs, 0);
});
