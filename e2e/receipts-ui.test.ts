import {before,after,test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser} from 'playwright-core';
import {start} from './operator-service.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
const storage='commerce-diagnosis-pending-v1';

async function setup(t:TestContext){
  const {call,base}=await start(t);
  const page=await browser.newPage({viewport:{width:360,height:820},reducedMotion:'reduce'});
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])});
  page.setDefaultTimeout(6500);
  const posts:string[]=[];
  page.on('request',r=>{if(r.method()==='POST')posts.push(new URL(r.url()).pathname)});
  return {page,base,call,posts};
}

for(const kind of ['diagnosis','supplement']){
  test('R44-R48: after reloading, recover the original '+kind+' with a missing acknowledgement, no business re-submit',async t=>{
    const {page,base,call,posts}=await setup(t);
    let dropped:any;
    await page.route(kind==='supplement'?'**/supplements':'**/api/runs',async route=>{
      if(route.request().method()!=='POST')return route.continue();
      dropped=await (await route.fetch()).json();
      await route.abort('failed');
    });
    await page.goto(base+'/#workbench');
    if(kind==='supplement')await page.selectOption('#demo-sample','gap');
    await page.click('#demo-run');
    if(kind==='supplement'){
      await page.click('#supplement-form summary');
      await page.click('#fill-demo');
      await page.click('#revision-preview');
      await page.click('#revision-confirm');
    }
    await page.waitForSelector('#pending-receipts:visible');
    assert.ok(dropped?.runId);
    const pending=await page.evaluate(k=>sessionStorage.getItem(k)!,storage);
    assert.equal(JSON.parse(pending).length,1);
    assert.doesNotMatch(pending,/商品|sku|store|run-|price|11-04|observation|示例|synth/i);
    const oldOps=(await call('/api/operations')).data;
    posts.length=0;
    await page.reload();
    await page.waitForSelector('#pending-receipts:visible');
    assert.equal(await page.isVisible('#result-overview'),false);
    assert.deepEqual(posts,[]);
    await page.locator('#pending-receipts>summary').press('Enter');
    await page.click('[data-check-receipt]');
    await page.waitForSelector('[data-open-receipt]');
    assert.match(await page.innerText('#pending-receipts'),kind==='diagnosis'?/已受理.*诊断/:/已受理.*复核/);
    assert.ok(!await page.isVisible('#result-overview'));
    assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth),true);
    await page.click('[data-open-receipt]');
    await page.waitForSelector('#result-overview:visible');
    await page.waitForSelector('#pending-receipts',{state:'hidden'});
    assert.equal(await page.getAttribute('#result-download','href'),base+dropped.statusUrl+'/report');
    assert.equal(await page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'[]').length,storage),0);
    assert.deepEqual(posts,['/api/runs/receipt']);
    const after=(await call('/api/operations')).data;
    assert.equal(after.counts.accepted,kind==='diagnosis'?1:2);
    assert.equal(after.counts.replayed,0);
    assert.equal(after.receipts.found,1);
    assert.equal(after.adapters.calls,oldOps.adapters.calls);
  });
}

test('R47: unknown receipt can be rechecked or explicitly ignored, no stale network response can take over',async t=>{
  const {base,page,call,posts}=await setup(t);
  await page.goto(base+'/#assistant');
  await page.evaluate(k=>sessionStorage.setItem(k,JSON.stringify([['a'.repeat(64),crypto.randomUUID()]])),storage);
  await page.reload();
  await page.click('#pending-receipts>summary');
  await page.click('[data-check-receipt]');
  await page.locator('#pending-receipts').filter({hasText:'未找到'}).waitFor();
  assert.match(await page.innerText('#pending-receipts'),/不能确认|无法确认/);
  const gate=Promise.withResolvers<void>();
  const ready=Promise.withResolvers<void>();
  t.after(()=>gate.resolve());
  await page.route('**/api/runs/receipt',async route=>{
    ready.resolve();
    await gate.promise;
    await route.fulfill({json:{intentVersion:'a'.repeat(64),inputVersion:'a'.repeat(64),
      runId:'run-00000000-0000-0000-0000-000000000000',kind:'diagnosis',status:'completed'}});
  });
  await page.click('[data-check-receipt]');
  await ready.promise;
  await page.click('[data-ignore-receipt]');
  assert.match(await page.innerText('#pending-receipts'),/不会取消/);
  await page.click('[data-confirm-ignore]');
  gate.resolve();
  await page.waitForSelector('#pending-receipts',{state:'hidden'});
  assert.equal(await page.locator('[data-open-receipt]').count(),0);
  assert.equal((await call('/api/runs')).data.count,0);
  assert.deepEqual(posts,['/api/runs/receipt','/api/runs/receipt']);
});

test('R44: all 24 unknown submissions survive quota pressure and no other job is sent',async t=>{
  const {page,base,call}=await setup(t);
  await page.goto(base+'/#workbench');
  const contents=await page.evaluate(k=>{
    const json=JSON.stringify(Array.from({length:24},(_,i)=>[i.toString(16).padStart(64,'0'),crypto.randomUUID()]));
    sessionStorage.setItem(k,json);
    return json;
  },storage);
  await page.reload();
  await page.click('#demo-run');
  await page.locator('#demo-feedback').filter({hasText:/24/}).waitFor();
  assert.equal(await page.evaluate(k=>sessionStorage.getItem(k),storage),contents);
  assert.equal((await call('/api/runs')).data.count,0);
});

test('R44: disabled storage still supports same-page reconciliation and flags the reload limit',async t=>{
  const {page,base,call}=await setup(t);
  await page.addInitScript(()=>Object.defineProperty(window,'sessionStorage',{get(){throw Error('storage off')}}));
  await page.route('**/api/runs',async r=>{
    if(r.request().method()!=='POST')return r.continue();
    await r.fetch();await r.abort('failed');
  });
  await page.goto(base+'/#workbench');
  await page.click('#demo-run');
  await page.click('#pending-receipts>summary');
  assert.match(await page.innerText('#pending-receipts'),/刷新后.*丢失/);
  await page.click('[data-check-receipt]');
  await page.click('[data-open-receipt]');
  await page.waitForSelector('#result-overview');
  assert.equal((await call('/api/runs')).data.count,1);
});

test('R47: mismatched lookup or mismatched report never clears the pending receipt, even across page refresh',async t=>{
  const {page,base}=await setup(t);
  await page.route('**/api/runs',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    await route.fetch();
    await route.abort('failed');
  });
  await page.goto(base+'/#workbench');
  await page.click('#demo-run');
  await page.waitForSelector('#pending-receipts');
  await page.reload();
  await page.click('#pending-receipts>summary');
  let id='';
  await page.route('**/api/runs/receipt',async route=>{
    const r=await route.fetch();
    const data=await r.json();
    id=data.runId;
    await route.fulfill({json:{...data,inputVersion:'0'.repeat(64)}});
  },{times:1});
  await page.click('[data-check-receipt]');
  await page.locator('#pending-receipts').filter({hasText:'未能核对'}).waitFor();
  assert.equal(await page.locator('[data-open-receipt]').count(),0);
  await page.click('[data-check-receipt]');
  await page.waitForSelector('[data-open-receipt]');
  await page.route('**/api/runs/'+id,async route=>{
    const r=await route.fetch();
    await route.fulfill({json:{...await r.json(),inputVersion:'0'.repeat(64)}});
  },{times:1});
  await page.click('[data-open-receipt]');
  await page.locator('#pending-receipts').filter({hasText:'保留提醒'}).waitFor();
  assert.equal(await page.isVisible('#result-overview'),false);
  assert.equal(await page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'[]').length,storage),1);
  await page.click('[data-open-receipt]');
  await page.waitForSelector('#result-overview');
  await page.waitForSelector('#pending-receipts',{state:'hidden'});
  assert.equal(await page.getAttribute('#result-download','href'),base+'/api/runs/'+id+'/report');
});
