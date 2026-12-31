
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir,readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import '../data.js';

const start=new URL('../../index.html',import.meta.url).href;
const screenshots=process.env.STORE_SCREENSHOTS;
async function capture(page,file) {
  if(!screenshots)return;
  await mkdir(screenshots,{recursive:true});
  await page.screenshot({path:join(screenshots,file+'.png'),fullPage:true});
}

test('offline store journey, comparisons, file import and export',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:990}});
  page.setDefaultTimeout(4000);
  const errors=[],requests=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text())});
  page.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.url())});
  const text=selector=>page.locator(selector).innerText();
  const action=key=>page.locator('[data-action="'+key+'"]').first().click();
  const select=(key,n)=>page.locator('[data-select="'+key+'"]').selectOption(String(n));
  const nav=async hash=>{
    await page.locator('[href="#'+hash+'"]').first().click();
    await page.waitForURL(url=>url.hash==='#'+hash);
    if(hash.includes('/'))await page.waitForSelector('.steps a[aria-current][href="#'+hash+'"]');
  };
  const download=async key=>{
    const [file]=await Promise.all([page.waitForEvent('download'),action(key)]);
    return readFile(await file.path(),'utf8');
  };
  await page.goto(start);
  assert.deepEqual(errors,[]);
  assert.match(await text('.metrics'),/7,000/);
  await capture(page,'desktop');
  await action('group:2');
  assert.match(await text('dialog'),/无法解释首次/);
  await page.keyboard.press('Escape');
  await page.fill('#sku-search','SKU-1001');
  assert.equal(await page.locator('.products tbody tr').count(),1);
  await page.locator('.products .product').first().click();
  assert.match(await text('dialog'),/满减券/);
  await action('close');
  await page.fill('#sku-search','');
  await select('filter','all');
  await action('next');
  assert.match(await text('.pager'),/2 \/ 17/);
  await action('prev');await action('sort');
  await page.fill('#question input','明天的天气？');
  await page.click('#question button');
  assert.equal(await page.locator('#question-error').isVisible(),true);
  await page.fill('#question input','为什么最近 7 天销量下降了？');
  await page.click('#question button');
  await page.waitForSelector('.stage');
  for(let i=1;i<=5;i++) {
    assert.equal(new URL(page.url()).hash,'#flow/M'+i);
    await capture(page,'step-'+i);
    if(i===2){
      assert.match(await text('.stats'),/52/);
      assert.equal(await page.locator('.dag .node').count(),6);
      assert.equal(await page.locator('.wires > path').count(),6);
      await action('impact');
      assert.match(await text('.recovery'),/重跑 6 个任务/);
      assert.equal(await page.locator('.dag .retry').count(),3);
      await capture(page,'recovery');
      await select('slots',1);
      assert.match(await text('.stats'),/52 轮/);
      await select('selected',2);await select('slots',3);
    }
    if(i===3){
      const before=await text('.stats');await select('budget',320);
      assert.notEqual(await text('.stats'),before);await select('budget',640);
    }
    if(i===4) {
      await page.locator('.stage table .link').first().click();
      assert.match(await text('dialog'),/补查前的线索/);
      assert.match(await text('dialog'),/缺少可核验的发生日期/);
      await action('close');
    }
    if(i===5){
      assert.match(await text('.timeline'),/第 1 次补查/);
      assert.match(await text('.timeline'),/M2 安排 rule\/1/);
      assert.match(await text('.timeline'),/M3 整理回执，来源为 SKU-1001/);
      assert.match(await text('.stage'),/与初跌矛盾/);
      await page.locator('.query-plan summary').click();
      assert.match(await text('.query-plan'),/允许并已读取/);
      await select('limit',0);assert.match(await text('.timeline'),/预算已用完/);
      assert.doesNotMatch(await text('.timeline'),/生效日 06\/10|M3 整理回执/);
      await select('limit',1);
    }
    await page.locator('.stage-footer .primary').click();
    await page.waitForSelector(i===5?'#question':'.steps a[aria-current][href="#flow/M'+(i+1)+'"]');
  }
  assert.match(await download('download'),/7,000 件/);
  await nav('compare');await page.waitForSelector('.bars');
  for(let i=1;i<=5;i++) {
    await nav('compare/M'+i);
    assert.equal(await page.locator('.bar-row').count(),2);
  }
  await nav('compare/M2');await capture(page,'compare');
  await select('slots',6);
  assert.match(await text('.scheduler-study'),/多用 1 轮/);
  await nav('overview');
  await action('data');
  const csv=await download('template');
  assert.match(csv,/门店ID/);
  const send=body=>page.locator('#file').setInputFiles({name:'test.csv',mimeType:'text/csv',buffer:Buffer.from(body)});
  await send('错误文件');
  await page.waitForSelector('#file-error:visible');
  await send(csv.replaceAll('青禾数码旗舰店','<img src=x>'));
  await page.waitForSelector('dialog',{state:'hidden'});
  assert.match(await text('.source'),/<img src=x>/);
  assert.equal(await page.locator('img').count(),0);
  assert.match(await text('.metrics'),/7,000/);
  await action('data');
  const flat=StoreData.demo();
  for(const p of flat.products)for(const row of p.rows)row.units=1;
  await send(StoreData.exportCSV(flat));
  await page.waitForSelector('dialog',{state:'hidden'});
  assert.match(await text('.insights'),/暂无商品/);
  await nav('flow/M1');await nav('flow/M2');
  assert.match(await text('.stage'),/无需安排查询/);
  await action('data');await action('demo');
  await page.waitForSelector('#question');
  await select('span',3);
  assert.match(await text('.section-title'),/06\/12/);
  await select('span',7);
  await page.reload();
  for(const width of [1024,1280,1366,1440,1920]) {
    await page.setViewportSize({width,height:840});
    for(const hash of ['overview','flow/M1','flow/M2','flow/M3','flow/M4','flow/M5','compare/M2']) {
      await page.goto(start+'#'+hash);
      await page.waitForSelector(hash==='overview'?'#question':'.steps a[aria-current][href="#'+hash+'"]');
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
      assert.ok(overflow<=1,hash+' at '+width+'px overflowed '+overflow+'px');
      assert.doesNotMatch(await text('body'),/undefined|NaN/);
      if([1024,1366].includes(width)&&['overview','flow/M2','compare/M2'].includes(hash)) {
        await capture(page,width+'-'+hash.replace('/','-'));
      }
    }
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(requests,[]);
});
