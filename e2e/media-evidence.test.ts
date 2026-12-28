import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
const proof=JSON.parse(await readFile('eval/results/ledger-review.json','utf8')).connection;
for(const width of [320,1280])test('F140/F145: compare every controlled response and the failed attempts offline at '+width,async t=>{
  const browser=await chromium.launch();
  const p=await browser.newPage({offline:true,reducedMotion:'reduce',viewport:{width,height:820}});
  const url=pathToFileURL(resolve('offline/ledger-review.html')).href;
  const errors:string[]=[];
  p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{if(r.url()!==url)errors.push(r.url())});
  t.after(async()=>{await browser.close();assert.deepEqual(errors,[])});
  p.setDefaultTimeout(2800);
  const fits=async()=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await p.goto(url);
  for(const [key,result] of [['reconnected',proof.first.contention],['recorded',proof.crossed]] as const){
    await p.selectOption('#trial',key);
    await p.selectOption('#connection','now');
    assert.equal(await p.locator('[data-role=receipt]').innerText(),result.byMethod.now.receipt+' / 120');
    await fits();
  }
  await p.locator('a[href="#continuity"]').press('Enter');
  await p.waitForURL(url+'#continuity');
  const stage=p.locator('#media-stage input');await stage.first().press('Space');
  for(const [n,label] of ['一致','暂不可用','拒用副本','一致'].entries()){
    if(n)await stage.nth(n-1).press('ArrowRight');
    assert.equal(await stage.nth(n).isChecked(),true);
    await p.locator('#media-new').filter({hasText:label}).waitFor();
    assert.ok((await p.locator('#media-prior').innerText()).includes('一致'));await fits();
    assert.equal(await p.locator('#media-new dd').count(),5);
    if(n===1||n===2)assert.match(await p.locator('#media-decision').innerText(),/原路径/);
  }
  await p.locator('#media-attempts summary').press('Enter');
  const attempts=p.locator('#media-attempts li');
  assert.equal(await attempts.count(),5);
  for(const [n,x] of proof.capacity.entries())assert.match(await attempts.nth(n).innerText(),new RegExp(x.rows+' / 500'));
  await p.locator('#media-crossed summary').press('Enter');
  for(const count of [proof.first.contention.byMethod.now.receipt,proof.crossed.byMethod.now.receipt])
    assert.ok((await p.locator('#media-crossed').innerText()).includes(count+' / 120'));
  await fits();
});
