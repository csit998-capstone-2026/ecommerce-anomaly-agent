import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';

test('R87–R91: named report questions use only matching citations and never invoke a tool or write operation',async t=>{
  const {submit,call,finished}=await start(t);
  const job=await finished((await submit('focus')).data.statusUrl);
  const before=(await call('/api/operations')).data;
  for(const [message,pattern] of [
    ['价格变化的反证有哪些？',/未查/],
    ['直接给这个商品补货',/只读/],
    ['明天能卖多少件？',/预测/],
    ['对缺货有什么反证？',/晚于|先降/],
  ] as const){
    const {status,data}=await call('/api/assistant/messages',{message,runId:job.runId});
    assert.equal(status,200);
    assert.equal(data.runId,job.runId);
    assert.equal(data.inputVersion,job.inputVersion);
    assert.match(data.answer,pattern);
    assert.deepEqual(data.referenceIds,message.includes('缺货')?['ev-stockout-2']:[]);
  }
  const after=(await call('/api/operations')).data;
  assert.equal(after.adapters.calls,before.adapters.calls);
  assert.equal(after.counts.accepted,before.counts.accepted);
  assert.equal(after.http.counts.total,before.http.counts.total+4);
});
test('R91: compare two named candidates on mobile and open the cited counterevidence in the same report',async t=>{
  const {base}=await start(t);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce',viewport:{width:355,height:828}});
  page.setDefaultTimeout(7000);
  await page.goto(base+'/#assistant');
  await page.click('#assistant-demo');
  await page.waitForSelector('#assistant-compare');
  const run=(await page.textContent('#assistant-context'))!.match(/run-[0-9a-f-]{36}/)![0];
  await page.click('#assistant-compare');
  const response=page.locator('.assistant-message.is-assistant').last();
  await response.locator('.assistant-references').waitFor();
  const text=await response.innerText();
  assert.match(text,/访客/);
  assert.match(text,/缺货/);
  assert.match(text,/反证/);
  assert.match(text,/后续|加重/);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const all=await page.locator('#assistant-readings button,#assistant-suggestions button').allInnerTexts();
  assert.equal(new Set(all).size,all.length);
  const position=await response.evaluate(el=>el.getBoundingClientRect().top-el.parentElement!.getBoundingClientRect().top);
  assert.ok(position>=-2,'on small screens a long reply starts with the answer, not its footnotes');
  const link=response.locator('a').filter({hasText:'ev-stockout-2'});
  assert.match(await link.getAttribute('aria-label')||'',/缺货.*反证/);
  assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
  await link.click();
  await page.locator('#evidence-list details[open]').filter({hasText:'ev-stockout-2'}).waitFor();
  assert.match(page.url(),new RegExp(run+'/ev-stockout-2'));
});
test('R95: isolate mismatched response identity or citations and keep the user question available',async t=>{
  const {base}=await start(t);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce'});
  page.setDefaultTimeout(5600);
  await page.goto(base+'/#assistant');
  await page.click('#assistant-demo');await page.waitForSelector('#assistant-readings button');
  for(const bad of [{runId:'run-123'},{inputVersion:'0'.repeat(64)},{referenceIds:['ev-stockout-99']}]){
    await page.route('**/api/assistant/messages',async r=>{
      const response=await r.fetch();
      await r.fulfill({json:{...await response.json(),...bad,answer:'do-not-render'}});
    },{times:1});
    await page.fill('#assistant-input','缺货的反证是什么？');await page.click('#assistant-send');
    await page.waitForSelector('#assistant-send:enabled');
    assert.match(await page.innerText('#assistant-feedback'),/不一致|不匹配/);
    assert.equal(await page.inputValue('#assistant-input'),'缺货的反证是什么？');
    assert.doesNotMatch(await page.innerText('#assistant-messages'),/do-not-render/);
    assert.equal(await page.locator('.assistant-references').count(),0);
  }
  await page.click('#assistant-send');await page.locator('.assistant-references').waitFor();
});
