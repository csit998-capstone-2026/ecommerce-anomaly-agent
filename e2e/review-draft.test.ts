import {test,before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser,type Page} from 'playwright-core';
import {start} from './operator-service.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser?.close()});
const value='input[data-day="2024-11-04"][data-metric="price"]';
const history=(id:string)=>'#run-history [data-run-id="'+id+'"]';
async function select(page:Page,id:string){
  await page.click(history(id));
  await page.waitForSelector('#report-link[href="/api/runs/'+id+'/report"]');
  await page.locator('#supplement-form').waitFor();
  if(!await page.isVisible(value))await page.click('#supplement-form summary');
}
async function open(t:TestContext,timezoneId='Asia/Shanghai'){
  const {base,call,submit,finished}=await start(t);
  const gap=(await call('/api/datasets/examples/gap')).data;
  const first=await finished((await submit('first',gap)).data.statusUrl);
  const second=await finished((await submit('second',gap)).data.statusUrl);
  assert.equal(first.inputVersion,second.inputVersion);
  const page=await browser.newPage({timezoneId,reducedMotion:'reduce',viewport:{width:360,height:800}});
  const problems:string[]=[],sent:string[]=[];
  page.on('pageerror',e=>problems.push(e.message));
  page.on('request',r=>{if(r.method()==='POST')sent.push(r.postData()||'')});
  t.after(async()=>{await page.close();assert.deepEqual(problems,[])});
  page.setDefaultTimeout(6000);
  await page.goto(base+'/#workbench');
  await select(page,first.runId);
  return {page,call,sent,a:first.runId,b:second.runId};
}

test('R75: two reports of the same input have independent in-memory drafts and require fresh confirmation',async t=>{
  const {page,a,b,sent,call}=await open(t);
  await page.click('#fill-demo');
  await page.fill(value,'0');
  await page.fill('#supplement-source','local-A-draft');
  const original=await page.inputValue('#supplement-updated');
  await page.click('#revision-preview');
  await page.waitForSelector('#revision-confirm');
  const rowA=page.locator('.run-history-item').filter({has:page.locator('[data-run-id="'+a+'"]')});
  assert.match(await rowA.innerText(),/草稿/);
  await select(page,b);
  assert.equal(await page.inputValue(value),'');
  await page.fill(value,'395');
  await page.fill('#supplement-source','local-B-draft');
  await select(page,a);
  assert.equal(await page.inputValue(value),'0');
  assert.equal(await page.inputValue('#supplement-source'),'local-A-draft');
  assert.equal(await page.inputValue('#supplement-updated'),original);
  assert.equal(await page.isVisible('#revision-confirm'),false);
  assert.match(await page.innerText('#revision-draft'),/恢复.*重新预览/);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage])),/local-A-draft|local-B-draft/);
  assert.equal(sent.length,1);
  await page.click('#revision-preview');await page.click('#revision-confirm');
  await page.waitForSelector('#revision-summary');
  assert.equal((await call('/api/runs')).data.count,3);
  assert.doesNotMatch(await rowA.innerText(),/草稿/);
  await select(page,b);
  assert.equal(await page.inputValue(value),'395');
  await page.reload();await select(page,b);
  assert.equal(await page.inputValue(value),'');
  assert.equal(sent.filter(body=>body.includes('local-B-draft')).length,0);
});
test('R76: clearing an unsent draft is reversible locally and example actions cannot overwrite it',async t=>{
  const {page,a,b,sent}=await open(t);
  await page.fill(value,'389.5');
  assert.ok(await page.isHidden('#fill-demo')||await page.isDisabled('#fill-demo'));
  assert.match(await page.innerText('#revision-draft'),/页面|刷新/);
  await page.click('#revision-clear');
  assert.equal(await page.inputValue(value),'');
  await page.click('#revision-undo');
  assert.equal(await page.inputValue(value),'389.5');
  await page.click('#revision-clear');
  await select(page,b);await select(page,a);
  assert.equal(await page.inputValue(value),'');
  assert.equal(await page.isVisible('#revision-undo'),false);
  assert.deepEqual(sent,[]);
  assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
});
test('R77: conflict between preview intent and local proposal never unlocks submit',async t=>{
  const {page,sent}=await open(t);
  await page.click('#fill-demo');
  for(const field of ['intentVersion','inputVersion']){
    await page.route('**/supplements/preview',async r=>{
      const response=await r.fetch();const data=await response.json();
      await r.fulfill({json:{...data,[field]:'a'.repeat(64)}});
    },{times:1});
    await page.click('#revision-preview');
    await page.waitForSelector('#revision-preview:enabled');
    assert.equal(await page.isVisible('#revision-confirm'),false);
    assert.match(await page.innerText('#revision-feedback'),/不一致|不匹配/);
  }
  assert.equal(sent.length,2);
});
test('R78: local update on the prior UTC day is explained before submission and no time is invented',async t=>{
  const {page,sent}=await open(t);
  await page.click('#fill-demo');
  await page.fill('#supplement-updated','2024-11-04T05:00');
  await page.locator('#supplement-time').filter({hasText:/2024-11-03.*UTC/}).waitFor();
  await page.click('#revision-preview');
  assert.match(await page.innerText('#revision-feedback'),/UTC/);
  assert.equal(sent.length,0);
  assert.equal(await page.inputValue('#csv-source-updated-at'),'');
  await page.fill('#csv-source-updated-at','2026-04-20T05:00');
  assert.match(await page.innerText('#csv-time-help'),/Asia\/Shanghai.*2026-04-19.*UTC/);
});
test('R78: a nonexistent local timestamp during daylight saving time is not silently shifted',async t=>{
  const {page,sent}=await open(t,'America/New_York');
  await page.fill('#csv-source-updated-at','2026-03-08T02:30');
  assert.match(await page.innerText('#csv-time-help'),/不存在|夏令时/);
  await page.click('#fill-demo');
  await page.fill('#supplement-updated','2026-03-08T02:30');
  await page.fill('#supplement-fetched','2026-03-09T08:00');
  await page.click('#revision-preview');
  assert.match(await page.innerText('#revision-feedback'),/不存在|夏令时/);
  assert.deepEqual(sent,[]);
});
