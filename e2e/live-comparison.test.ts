import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createAppServer } from '../src/server.ts';

const server = createAppServer();
let root: string;
before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  root = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
});
after(async () => { if (server.listening) await new Promise<void>(resolve => server.close(() => resolve())); });
const url = (q:string) => root + '/api/experiments/replay/' + q;
async function run(q:string) {
  const res = await fetch(url(q));
  assert.equal(res.status,200);
  const result = await res.json();
  assert.equal(result.synthetic,true);
  assert.equal(result.module,+q[0]);
  assert.doesNotMatch(JSON.stringify(result), /"observations"|"labels"|"userId"|"sourceUpdatedAt"/);
  return result;
}

test('M1 M2 M3 M4 M5 run isolated calculations, not a historical score lookup',async()=>{
  const m1 = await run('1');
  assert.equal(m1.before.reads-m1.after.reads,1);
  assert.equal(m1.after.preservedSales,true);
  assert.equal(m1.sameVerdict,true);
  for (const budget of [32,96,1024]){
    const m2 = await run('2?budget='+budget);
    assert.ok(m2.after.tokens<=budget);
    assert.equal(m2.after.counted,m2.after.tokens);
    assert.equal(m2.after.full+m2.after.summary+m2.after.omitted,4);
    if(budget===32) assert.ok(m2.after.omitted>0);
  }
  for (const condition of ['stale','approval']){
    const m3 = await run('3?condition='+condition);
    assert.equal(m3.before.reads,1);
    assert.equal(m3.after.reads,0);
    assert.equal(m3.after.action,condition==='stale'?'block':'request_approval');
  }
  const m4 = await run('4');
  assert.equal(m4.before.top,'stockout');
  assert.equal(m4.after.top,'traffic_decline');
  const m5 = await run('5');
  assert.equal(m5.before.verdict,'insufficient');
  assert.equal(m5.after.verdict,'supported');
  assert.ok(m5.after.queries.includes('promotion_active'));
  assert.equal((await (await fetch(root+'/api/runs')).json()).count,0);
  for(const path of ['6','2?budget=-1','1?file=test','2?budget=32&budget=1024','3?condition=skip']){
    assert.ok((await fetch(url(path))).status>=400);
  }
  assert.equal((await fetch(url('3'),{method:'POST'})).status,405);
});

test('live controls work by keyboard and a late response cannot overwrite the new experiment',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:720},reducedMotion:'reduce'});
  page.setDefaultTimeout(5000);
  await page.goto(root+'/#experiments');
  const go=page.locator('#replay-start');
  assert.equal(await go.count(),1);
  const module=(i:number)=>page.locator('[data-mock-module="'+i+'"]');
  const result=page.locator('#replay-output');
  await module(2).press('Enter');
  await page.selectOption('#replay-parameter','32');
  await go.click();
  await result.filter({hasText:'cl100k_base'}).waitFor();
  await module(3).click();
  await page.selectOption('#replay-parameter','approval');
  await go.click();
  await result.filter({hasText:'申请审批'}).waitFor();
  let release!:()=>void;
  const wait=new Promise<void>(resolve=>{ release=resolve; });
  await page.route('**/replay/1',async route=>{ await wait; await route.continue(); });
  await module(1).click();
  const pending=page.waitForRequest('**/replay/1');
  await go.click();
  await pending;
  await module(5).click();
  const done=page.waitForResponse('**/replay/1');
  release();
  await done;
  await go.click();
  await result.filter({hasText:'促销'}).waitFor();
  assert.doesNotMatch(await result.innerText(),/全图/);
  await page.setViewportSize({width:375,height:812});
  await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth);
});
