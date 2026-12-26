import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';

const api='/api/evaluations/read-repair';

test('R66: read failure scenarios are fixed experiments, not an interface for injecting faults',async t=>{
  const {call}=await start(t);
  const result=await call(api);
  assert.equal(result.status,200);
  assert.equal(result.data.summary.all.n,306);
  assert.equal(result.data.summary.recoverable.local.calls,1080);
  assert.equal(result.data.summary.recoverable.savedCalls,396);
  assert.ok(!result.data.rows);
  assert.equal((await call(api+'?fault=omit')).status,400);
  assert.equal((await call(api,{fault:'error'})).status,405);
  assert.equal((await call('/api/runs')).data.count,0);
  assert.equal((await call('/api/operations')).data.adapters.calls,0);
});

test('R63-R65: open once on demand, compare a real call ledger and export only the selected group',async t=>{
  const {base}=await start(t);
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:360,height:830},reducedMotion:'reduce',acceptDownloads:true});
  page.setDefaultTimeout(6500);
  let loads=0;
  const errors:string[]=[];
  page.on('request',r=>{if(r.url().endsWith(api))loads++});
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base+'/#experiments');
  await page.waitForSelector('#repair-review summary');
  assert.equal(loads,0);
  await page.locator('#repair-review summary').press('Enter');
  await page.waitForSelector('#repair-condition');
  const data=page.locator('#repair-lab');
  assert.match(await data.innerText(),/188/);
  assert.match(await data.innerText(),/1,476.*1,080/s);
  assert.match(await data.innerText(),/396.*26\.8%/);
  assert.match(await data.innerText(),/11 份合成.*1 份公开/s);
  assert.equal(await data.locator('tbody tr').count(),4);
  for(const condition of ['clean','reverse','error','duplicate','alter','recoverable','both','denied','approval','omit']){
    await page.selectOption('#repair-condition',condition);
    assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth+1),condition);
    const content=await data.innerText();
    assert.doesNotMatch(content,/undefined|NaN|Infinity|真实准确率达到/);
    if(condition==='approval'||condition==='both'||condition==='denied'){
      assert.match(content,/隔离/);
      assert.doesNotMatch(await page.innerText('#repair-effect'),/节省|少读|减少|%/);
    }
    if(condition==='reverse')assert.match(content,/引用|证据顺序/);
  }
  await page.click('#repair-traces summary');
  const local=page.locator('[data-repair-plan=local]');
  const restart=page.locator('[data-repair-plan=restart]');
  assert.equal(await local.locator('li').count(),4);
  assert.equal(await restart.locator('li').count(),5);
  assert.equal(await local.locator('li').filter({hasText:'访客'}).count(),1);
  assert.equal(await restart.locator('li').filter({hasText:'访客'}).count(),2);
  assert.match(await local.innerText(),/销量.*索引.*缺行.*销量.*逐行/s);
  const [file]=await Promise.all([page.waitForEvent('download'),page.click('#repair-csv')]);
  assert.equal(file.suggestedFilename(),'read-repair-omit.csv');
  const chunks=[];
  for await(const b of await file.createReadStream())chunks.push(b);
  const text=Buffer.concat(chunks).toString();
  assert.equal(text.trim().split('\n').length,5);
  assert.match(text,/少一行|缺行/);
  assert.doesNotMatch(text,/备用路径受限|重复记录|#REF!|undefined/);
  await file.delete();
  assert.equal(loads,1);
  assert.deepEqual(errors,[]);
});

test('R63: an unavailable call audit stays confined to its own panel and can be retried',async t=>{
  const {base}=await start(t);
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(5500);
  await page.route('**'+api,r=>r.fulfill({status:409,json:{error:'invalid'}}),{times:1});
  await page.goto(base+'/#experiments');
  await page.click('#repair-review summary');
  await page.waitForSelector('#repair-retry');
  assert.equal(await page.locator('#repair-lab tbody tr').count(),0);
  await page.click('#repair-retry');
  await page.waitForSelector('#repair-condition');
  await page.click('[data-view=workbench]');
  await page.click('#demo-run');
  await page.waitForSelector('#result-overview');
});
