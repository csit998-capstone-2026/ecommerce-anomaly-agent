import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';

test('R609: self contained numeric review separates a budget gap from an absent direction',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1336,height:913},reducedMotion:'reduce'});
  const url=pathToFileURL(resolve('offline/value-review.html')).href;
  const traffic:string[]=[],errors:string[]=[];
  page.on('request',r=>{if(r.url()!==url)traffic.push(r.url())});
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(4000);
  await page.goto(url);
  const text=async(s:string)=>page.locator(s).innerText();
  assert.match(await text('h1'),/访客.*缺货/);assert.match(await text('body'),/合成/);
  assert.match(await text('#consumed'),/680/);
  assert.equal(await page.locator('#facts button').count(),3);
  assert.ok((await text('#coverage')).includes('原无反证'));
  await page.locator('#facts button[data-id="ev-stockout-2"]').press('Enter');
  assert.match(await text('#details'),/2025-06-01/);
  assert.match(await text('#details'),/2025-05-28/);
  assert.match(await text('#details'),/25 行/);
  assert.equal(await page.locator('tbody tr').count(),25);
  await page.locator('#raw summary').press('Enter');
  const v=JSON.parse(await text('#body'));
  assert.equal(v.layout,'runs');assert.equal(v.facts.length,3);
  await page.locator('#raw summary').press('Enter');
  await page.selectOption('#choice','rows');
  assert.match(await text('#consumed'),/827/);
  assert.match(await text('#coverage'),/未放入支持证据/);
  await page.selectOption('#choice','joint');await page.selectOption('#limit','768');
  assert.match(await text('#consumed'),/488/);
  assert.match(await text('#coverage'),/未放入反证/);
  assert.equal(await page.locator('#facts button').count(),2);
  assert.ok(!(await text('#facts')).includes('晚于'));
  await page.selectOption('#limit','256');
  assert.match(await text('#empty'),/不足/);
  assert.equal(await page.locator('#facts button,tbody tr').count(),0);
  assert.equal(await page.locator('#raw').isVisible(),false);
  assert.equal(await page.locator('#fit').isVisible(),false);
  await page.selectOption('#limit','1024');
  await page.selectOption('#choice','explanation');
  assert.match(await text('#empty'),/拦截/);
  await page.locator('#fit').press('Space');
  assert.equal(await page.locator('#choice').inputValue(),'joint');
  for(const width of [950,768,390,320]){
    await page.setViewportSize({width,height:830});
    await page.locator('#facts button[data-id="ev-traffic_decline-4"]').click();
    assert.match(await text('#details'),/2025-05-21/);
    assert.match(await text('#details'),/977/);
    await page.locator('#raw').evaluate((s:any)=>{s.open=true});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    if(width<450){
      assert.equal(await page.locator('#scroll').evaluate(s=>s.scrollWidth<=s.clientWidth),true);
      await page.locator('#to-detail').press('Enter');
      assert.equal(await page.evaluate(()=>document.activeElement?.id),'row-title');
      await page.locator('#to-claims').press('Enter');
      assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-id')),'ev-traffic_decline-4');
    }
    assert.ok(await page.locator('#facts button').evaluateAll(ns=>ns.every(n=>n.getBoundingClientRect().height>=44)));
  }
  assert.deepEqual(traffic,[]);assert.deepEqual(errors,[]);
});

test('R627: offline source comparison keeps the question and values stable through every control',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:1160,height:840},reducedMotion:'reduce'});
  const address=pathToFileURL(resolve('offline/source-review.html')).href;
  const errors:string[]=[];
  p.on('request',r=>{if(r.url()!==address)errors.push(r.url())});
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(3800);
  await p.goto(address);
  assert.equal(await p.locator('#origin').inputValue(),'alternate');
  assert.match(await p.innerText('h1'),/访客.*转化/);
  assert.match(await p.innerText('#kind'),/合成/);
  assert.match(await p.innerText('#consumed'),/570/);
  assert.match(await p.innerText('#used'),/循环/);
  const info=()=>p.locator('#body').textContent().then(body=>JSON.parse(body!));
  const initial=await info();
  await p.selectOption('#choice','daily');
  assert.match(await p.innerText('#consumed'),/658/);
  assert.deepEqual((await info()).facts,initial.facts);
  await p.selectOption('#choice','old');
  assert.match(await p.innerText('#coverage'),/未放入/);
  await p.selectOption('#limit','768');
  assert.match(await p.innerText('#empty'),/不足/);
  assert.match(await p.innerText('#fit'),/当前上限.*2 项/);
  await p.locator('#fit').press('Enter');
  assert.equal(await p.locator('#limit').inputValue(),'768');
  assert.equal(await p.evaluate(()=>document.activeElement?.id),'choice');
  assert.equal(await p.locator('#fit').isVisible(),false);
  assert.equal(await p.locator('#choice').inputValue(),'cycle');
  assert.equal(await p.locator('#facts button').count(),2);
  await p.selectOption('#limit','1024');
  for(const [key,active] of [['original','runs'],['irregular','daily'],['alternate','cycle']]){
    await p.selectOption('#origin',key!);
    assert.equal((await info()).layout,active);
    assert.deepEqual((await info()).facts,initial.facts);
  }
  for(const width of [995,740,354,320]){
    await p.setViewportSize({width,height:790});
    for(const v of ['weekday','switch','alternate']){
      await p.selectOption('#origin',v);
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.equal(await p.locator('#facts button').count(),2);
    }
  }
  assert.deepEqual(errors,[]);
});
