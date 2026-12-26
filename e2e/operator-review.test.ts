import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {chromium,type Browser} from 'playwright-core';
import {createAppServer} from '../src/server.ts';

const server=createAppServer();
let base:string,browser:Browser;
before(async()=>{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  assert.ok(address&&typeof address!=='string');
  base='http://127.0.0.1:'+address.port;
  browser=await chromium.launch();
});
after(async()=>{server.closeAllConnections();server.close();await browser?.close()});

test('the paired-experiment API is aggregate only, bounded and needs no remote sources',async()=>{
  const url=base+'/api/evaluations/operator';
  const r=await fetch(url);
  assert.equal(r.status,200);
  const body=await r.text();
  assert.equal(JSON.parse(body).decision.totals.old.correct,782);
  assert.ok(body.length<80000);
  assert.doesNotMatch(body,/skuId|caseId|op-[0-9a-f]{18}|diagnosisCase|data\/mock/);
  assert.equal((await fetch(url+'?input=file')).status,400);
  assert.equal((await fetch(url,{method:'POST'})).status,405);
});

test('five owners can change real experimental conditions, inspect tradeoffs and download the selected rows',async t=>{
  const page=await browser.newPage({reducedMotion:'reduce'});
  t.after(()=>page.close());
  page.setDefaultTimeout(5000);
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  const requests:string[]=[];
  page.on('request',r=>requests.push(r.url()));
  await page.goto(base+'/#assistant');
  await page.waitForSelector('#api-status:not(.loading)');
  assert.ok(!requests.some(u=>u.includes('/evaluations/')));
  await page.click('[data-view=experiments]');
  const board=page.locator('#operator-review');
  const buttons=board.locator('[data-study-module]');
  await buttons.first().waitFor();
  assert.equal(await buttons.count(),5);
  for(const [i,name] of ['Yan Zhuo','Yan Han','Zheng Sitian','Li Yiheng','Li Zhen'].entries())
    assert.ok((await buttons.nth(i).innerText()).includes(name));
  const detail=page.locator('#study-detail');
  const select=async(value:string)=>{await page.selectOption('#study-condition',value)};
  assert.match(await detail.innerText(),/320/);
  assert.match(await detail.innerText(),/14.72%/);
  await select('current');
  assert.match(await detail.innerText(),/0.48%/);
  assert.match(await detail.innerText(),/未见|没有|更慢|增加/);
  await buttons.nth(1).press('Enter');
  await select('32');
  const evidence=await detail.innerText();
  assert.match(evidence,/120.*145.*175/s);
  assert.match(evidence,/223/);
  await select('512');
  assert.match(await detail.innerText(),/223.*223.*223/s);
  await buttons.nth(2).click();
  assert.match(await detail.innerText(),/88.40%/);
  assert.match(await detail.innerText(),/88.55%/);
  await select('correlated');
  assert.match(await detail.innerText(),/相关/);
  await buttons.nth(3).click();
  assert.match(await detail.innerText(),/807.*900/s);
  await select('combined');
  assert.match(await page.innerText('.study-report h2'),/排序和补查/);
  assert.match(await detail.innerText(),/782.*947/s);
  assert.match(await detail.innerText(),/错判|仍有|未答对/);
  await buttons.nth(4).click();
  const policy=await detail.innerText();
  assert.match(policy,/947/);
  assert.match(policy,/55 次/);
  assert.match(policy,/模拟/);
  await select('2');
  assert.match(await detail.innerText(),/712.*729/s);
  const [file]=await Promise.all([page.waitForEvent('download'),page.click('#study-csv')]);
  const text=await readFile(await file.path(),'utf8');
  assert.ok(text.includes('729')&&text.includes('712')&&text.includes('补查'));
  assert.doesNotMatch(text,/op-[0-9a-f]{18}|run-|storeId/);
  for(const width of [320,375,768,1080,1440]){
    await page.setViewportSize({width,height:800});
    for(const button of await buttons.all()){
      await button.click();
      if(width<=620)assert.ok(await page.locator('#study-detail>.study-table').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      assert.ok(await board.evaluate(b=>b.scrollWidth<=b.clientWidth+1),'width '+width);
    }
  }
  assert.equal(requests.filter(u=>u.endsWith('/api/evaluations/operator')).length,1);
  assert.ok(requests.every(u=>u.startsWith(base)||u.startsWith('blob:')));
  assert.deepEqual(errors,[]);
});

test('a verification failure is explicit and retryable, never substituted by example values',async t=>{
  const page=await browser.newPage();
  t.after(()=>page.close());
  await page.route('**/api/evaluations/operator',r=>r.fulfill({status:409,json:{error:'unverified'}}),{times:1});
  await page.goto(base+'/#experiments');
  const panel=page.locator('#operator-review');
  await panel.locator('#study-retry').waitFor({timeout:5000});
  assert.match(await panel.innerText(),/npm run check:operator/);
  assert.equal(await panel.locator('[data-study-module]').count(),0);
  await panel.locator('#study-retry').click();
  await panel.locator('[data-study-module]').first().waitFor();
  await page.click('[data-view=workbench]');
  await page.click('#demo-run');
  await page.waitForSelector('#report-link:visible');
});
