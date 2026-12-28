import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';

async function full(t:TestContext){
  const server=await start(t,{maxRecords:1,maxKeys:2,keyRetentionMs:60_000});
  const a=await server.finished((await server.submit('private-key-A')).data.statusUrl);
  const b=await server.finished((await server.submit('private-key-B')).data.statusUrl);
  return {...server,a,b};
}

test('R79-R81: fresh keyed submissions are refused with precise limits while replays and receipt checks still work',async t=>{
  const {submit,call,a,b,example}=await full(t);
  const batch=await Promise.all(Array.from({length:20},(_,i)=>submit('declined-'+i)));
  assert.ok(batch.every(r=>r.status===429&&r.data.code==='KEY_CAPACITY'));
  assert.ok(batch.every(r=>Number(r.headers.get('retry-after'))>30&&Number(r.headers.get('retry-after'))<=60));
  assert.equal((await submit('private-key-A')).status,410);
  assert.equal((await submit('private-key-A',{...example,synthetic:false})).status,409);
  assert.equal((await submit('private-key-B')).data.runId,b.runId);
  assert.equal((await call('/api/runs/receipt',{intentVersion:b.inputVersion},{'Idempotency-Key':'declined-0'})).status,404);
  const data=(await call('/api/operations')).data;
  assert.equal(data.counts.accepted,2);
  assert.equal(data.counts.rejected,20);
  assert.equal(data.counts.evictions,1);
  assert.ok(data.keys.nextReleaseMs>0&&data.keys.nextReleaseMs<=60000);
  assert.deepEqual({...data.keys,nextReleaseMs:0},{limit:2,retained:1,protected:1,available:0,
    reclaimed:0,rejected:20,nextReleaseMs:0});
  for(const id of [a.runId,b.runId,a.inputVersion,'private-key','declined-0',a.skuId])assert.ok(!JSON.stringify(data).includes(id));
  assert.ok(data.http.issues.some((item:any)=>item.reason==='retention'));
  assert.equal((await call('/api/runs')).data.runs[0].runId,b.runId);
  assert.equal((await submit()).status,202);
});

async function workspace(t:TestContext,base:string){
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce',viewport:{width:350,height:735}});
  page.setDefaultTimeout(6500);
  await page.goto(base+'/#workbench');
  await page.locator('#dataset-file:enabled').waitFor({state:'attached'});
  return page;
}
test('R81/R82: a confirmed initial refusal says when to retry and cannot consume pending receipt slots',async t=>{
  const {base,call}=await full(t),page=await workspace(t,base);
  await page.click('#demo-run');
  await page.waitForSelector('#run-error');
  assert.match(await page.innerText('#run-error'),/保护.*\d+ 秒/);
  assert.equal(await page.isVisible('#pending-receipts'),false);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('commerce-diagnosis-pending-v1')),null);
  await page.click('#operations>summary');
  await page.locator('#operations-keys').filter({hasText:/保护/}).waitFor();
  assert.match(await page.innerText('#operations-keys'),/已关联 1.*保护 1.*可用 0/);
  await page.click('#operations-http>summary');
  assert.match(await page.innerText('#operations-issues'),/保护/);
  assert.equal((await call('/api/runs')).data.count,1);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
});

test('R82: a lost ACK followed by a refused receipt check keeps the original key and the receipt can still be found',async t=>{
  const {base,call}=await start(t);
  const page=await workspace(t,base);
  const calls:string[]=[];
  await page.route('**/api/runs',async r=>{
    if(r.request().method()!=='POST')return r.continue();
    calls.push(r.request().headers()['idempotency-key']!);
    if(calls.length===1){await r.fetch();return r.abort('failed')}
    return r.continue();
  });
  await page.route('**/api/runs/receipt',async r=>{
    calls.push(r.request().headers()['idempotency-key']!);
    await r.fulfill({status:429,json:{code:'UPLOAD_CAPACITY',error:'busy'},
      headers:{'retry-after':'1','x-request-id':'bb2c0c40-8661-4141-a524-83b85a6f578e'}});
  },{times:1});
  await page.click('#demo-run');
  await page.waitForSelector('#run-error');
  await page.click('#run-button');
  await page.locator('#run-error').filter({hasText:/核对/}).waitFor();
  assert.equal(calls.length,2);
  assert.equal(calls[0],calls[1]);
  await page.click('#pending-receipts>summary');
  await page.click('[data-check-receipt]');
  await page.waitForSelector('[data-open-receipt]');
  assert.equal((await call('/api/runs')).data.count,1);
});

test('R82: review refused before a child is created leaves the preview available and no spurious lost ACK',async t=>{
  const {base,submit,call,finished}=await start(t,{maxRecords:1,maxKeys:2,keyRetentionMs:60000});
  await finished((await submit('predecessor')).data.statusUrl);
  const page=await workspace(t,base);
  await page.selectOption('#demo-sample','gap');
  await page.click('#demo-run');
  await page.click('#supplement-form summary');
  await page.click('#fill-demo');await page.click('#revision-preview');await page.click('#revision-confirm');
  await page.waitForSelector('#revision-feedback[data-state="error"]');
  assert.match(await page.innerText('#revision-feedback'),/保护.*\d+ 秒/);
  assert.equal(await page.isVisible('#pending-receipts'),false);
  assert.ok(await page.isEnabled('#revision-confirm'));
  assert.equal((await call('/api/operations')).data.counts.revisions,0);
});
