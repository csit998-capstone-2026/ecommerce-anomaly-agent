import {test,before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {chromium,type Browser,type Page} from 'playwright-core';
import {localTokenizer} from '../src/experiments/replay.ts';
import {createDesk} from '../scripts/followup/server.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});

async function setup(t:TestContext){
  const folder=await mkdtemp(join(tmpdir(),'desk-ui-')),counter=await localTokenizer();
  t.after(()=>rm(folder,{recursive:true,force:true}));
  async function start(port:number){
    const server=createDesk(folder,{contextTokenCounter:counter});
    server.listen(port,'127.0.0.1');await once(server,'listening');
    t.after(()=>server.shutdown());
    const address=server.address();assert.ok(address&&typeof address!=='string');
    return {stop:()=>server.shutdown(),port:address.port};
  }
  const initial=await start(0),base='http://127.0.0.1:'+initial.port;
  const context=await browser.newContext({timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  const errors:string[]=[];
  context.on('weberror',e=>errors.push(e.error().message));
  context.on('request',r=>{if(!r.url().startsWith(base+'/'))errors.push('unexpected origin')});
  context.setDefaultTimeout(6500);
  t.after(async()=>{await context.close();assert.deepEqual(errors,[])});
  const tab=async(width=1280)=>{
    const page=await context.newPage();await page.setViewportSize({width,height:820});return page;
  };
  const run=async(p:Page,sample:string)=>{
    await p.goto(base+'/#workbench');
    await p.selectOption('#demo-sample',sample);await p.click('#demo-run');
    await p.waitForSelector('#result-download[href]');
    const path=(await p.getAttribute('#result-download','href'))!;
    assert.equal(await p.getAttribute('#followup-register','href'),'/followup#run/'+new URL(path,base).pathname.split('/')[3]);
    assert.equal(await p.getAttribute('#followup-link','href'),'/followup');
    assert.ok(await fits(p));
    const next=context.waitForEvent('page');
    await p.locator('#followup-register').press('Enter');
    const d=await next;
    await d.waitForSelector('#editor[open] #save');
    return d;
  };
  const list=async()=>(await fetch(base+'/api/followup',{headers:{'X-Followup':'1'}})).json();
  return {base,run,tab,list,restart:async()=>{await initial.stop();await start(initial.port)}};
}
async function fits(p:Page){
  return p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
    [...document.querySelectorAll('dialog[open]')].every(d=>d.scrollWidth<=d.clientWidth+2));
}
async function registration(p:Page){
  await p.fill('#owner','小赵');await p.fill('#due','2021-01-02');
  await p.fill('#note','核对活动结束日期 <img src=x>');await p.locator('#save').press('Enter');
}
const atRev=(p:Page,n:number)=>p.locator('#editor[open] #edition').filter({hasText:'第 '+n+' 版'}).waitFor();
test('F01,02,03,07,08: actual workflow from demo to due date, closure, restart and reopening',async t=>{
  const {run,tab,list,base,restart}=await setup(t);
  const p=await run(await tab(320),'02');
  await p.setViewportSize({width:320,height:730});
  assert.match(await p.innerText('#reference'),/优先核对访客下降/);
  assert.match(await p.innerText('#reference'),/91\.4%/);
  assert.match(await p.innerText('#reference'),/合成/);
  assert.equal((await list()).count,0);assert.ok(await fits(p));
  await registration(p);await atRev(p,1);
  assert.equal((await list()).count,1);
  assert.equal(await p.locator('#entries img').count(),0);
  await p.click('#dismiss');await p.click('#quick-late');
  await p.locator('#items').filter({hasText:'小赵'}).waitFor();
  assert.ok(await fits(p));
  await p.fill('#search','无匹配项');
  await p.locator('#empty').filter({hasText:'筛选'}).waitFor();
  await p.click('#clear-filters');
  await p.locator('#items [data-item]').first().press('Enter');
  await atRev(p,1);
  assert.equal(await p.inputValue('#action'),'start');
  await p.fill('#note','开始核实');await p.click('#save');await atRev(p,2);
  await p.selectOption('#action','finish');
  assert.ok(await p.isDisabled('#due'));
  await p.fill('#note','已核对平台访客');await p.click('#save');await atRev(p,3);
  const href=p.url();
  await restart();await p.reload();await atRev(p,3);
  assert.equal(p.url(),href);
  assert.equal(await p.inputValue('#action'),'reopen');
  assert.match(await p.innerText('#report-state'),/未保留|不在|已清空/);
  await p.fill('#note','有新记录，需要再核实');await p.click('#save');await atRev(p,4);
  assert.ok(await fits(p));
  assert.equal((await list()).items[0].status,'working');
  await p.goto(base+'/followup');await p.click('#monitor summary');
  await p.locator('#runtime').filter({hasText:'本次启动'}).waitFor();
  assert.ok(await fits(p));
});
test('F04/F05: conflict leaves a usable draft and requires a fresh explicit save',async t=>{
  const {run,tab,list}=await setup(t);
  const a=await run(await tab(),'04');await registration(a);await atRev(a,1);
  const b=await tab(370);await b.goto(a.url());await atRev(b,1);
  await b.fill('#note','我在补查入库记录');await b.fill('#due','2029-01-01');
  await a.fill('#owner','小方');await a.fill('#note','已开始补回访客');await a.click('#save');await atRev(a,2);
  await b.click('#save');await b.waitForSelector('#conflict:visible');
  assert.match(await b.innerText('#conflict'),/小方/);
  assert.equal(await b.inputValue('#note'),'我在补查入库记录');
  assert.ok(await b.isDisabled('#save'));assert.ok(await fits(b));
  await b.click('#rebase');await atRev(b,2);
  assert.equal(await b.inputValue('#action'),'note');assert.equal(await b.inputValue('#owner'),'小方');
  assert.equal(await b.inputValue('#due'),'2029-01-01');
  assert.equal((await list()).items[0].revision,2);
  await b.click('#save');await atRev(b,3);
  assert.equal((await list()).items[0].note,'我在补查入库记录');
});
test('F04/F08: lost acknowledgement, reload, lookup only, no resubmission or private browser values',async t=>{
  const {run,tab,list}=await setup(t);
  const p=await run(await tab(),'02');
  const posts:string[]=[];
  p.on('request',r=>{if(r.method()==='POST')posts.push(new URL(r.url()).pathname)});
  await p.route('**/api/followup',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const res=await route.fetch();await res.dispose();await route.abort('failed');
  });
  await registration(p);
  await p.waitForSelector('#resolve-save:visible');
  assert.equal((await list()).count,1);
  const storage=await p.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
  assert.doesNotMatch(storage,/活动结束日期|小赵|2021-01-02|skuId|storeId/);
  await p.reload();await p.click('#resolve-save');await atRev(p,1);
  assert.deepEqual(posts,['/api/followup','/api/followup/receipt']);
  assert.equal((await list()).count,1);
  assert.equal(await p.isVisible('#resolve-save'),false);
});
test('F06: preview the later result and attach once. Original and revised decisions stay visible',async t=>{
  const {run,tab,list}=await setup(t);
  const work=await tab(),p=await run(work,'gap');
  await registration(p);await atRev(p,1);
  const original=await work.getAttribute('#result-download','href');
  await work.click('#supplement-form summary');await work.click('#fill-demo');
  await work.click('#revision-preview');await work.click('#revision-confirm');
  await work.waitForFunction(prev=>{
    const href=document.querySelector('#result-download')?.getAttribute('href');return !!href&&href!==prev;
  },original);
  const newTab=work.context().waitForEvent('page');
  await work.click('#followup-register');
  const q=await newTab;
  await q.locator('#editor[open] #save').filter({hasText:'关联补查'}).waitFor();
  assert.match(await q.innerText('#reference'),/原记录|上次/);
  await q.fill('#note','核对到店内价 415');await q.click('#save');await atRev(q,2);
  assert.equal((await list()).count,1);
  assert.match(await q.innerText('#entries'),/暂缓归因/);
  assert.match(await q.innerText('#entries'),/优先核对/);
});

test('F11: when no request arrived, look up first, then retry with exactly the original key and body',async t=>{
  const {run,tab,list}=await setup(t);
  const p=await run(await tab(),'04');
  const writes:{key:string;body:string}[]=[];
  await p.route('**/api/followup',async route=>{
    const req=route.request();
    if(req.method()!=='POST')return route.continue();
    writes.push({key:req.headers()['idempotency-key']!,body:req.postData()!});
    if(writes.length===1)await route.abort('failed');
    else await route.continue();
  });
  await registration(p);await p.click('#resolve-save');await p.waitForSelector('#repeat:visible');
  assert.equal((await list()).count,0);
  assert.equal(writes.length,1);
  await p.click('#repeat');await atRev(p,1);
  assert.ok(writes[0]!.key);
  assert.deepEqual(writes,[writes[0],writes[0]]);
  assert.equal((await list()).count,1);
});
test('F12: a wrong registration and then a mismatched receipt must not change the current product',async t=>{
  const {run,tab,list}=await setup(t);
  const a=await run(await tab(),'02');
  await registration(a);await atRev(a,1);
  const id=(await list()).items[0].id;
  const p=await run(await tab(),'04');
  const sku=await p.innerText('#reference h3');
  await p.route('**/api/followup',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const res=await route.fetch();
    await route.fulfill({response:res,json:{...await res.json(),id}});
  });
  await p.route('**/api/followup/receipt',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,headers:{...response.headers(),'x-followup-key':'0'.repeat(64)}});
  },{times:1});
  await registration(p);await p.waitForSelector('#resolve-save:visible');
  assert.equal((await list()).count,2);
  assert.equal(await p.innerText('#reference h3'),sku);
  assert.match(await p.inputValue('#note'),/活动结束/);
  await p.click('#resolve-save');
  await p.locator('#uncertain-text').filter({hasText:'不匹配'}).waitFor();
  assert.equal(await p.innerText('#reference h3'),sku);
  assert.ok(!await p.isVisible('#repeat'));
  await p.click('#resolve-save');await atRev(p,1);
  assert.equal(await p.innerText('#reference h3'),sku);
  assert.ok(!p.url().includes(id));
  assert.equal((await list()).count,2);
});
test('F13: stale details cannot take over a newly selected item',async t=>{
  const {run,tab,list,base}=await setup(t);
  for(const sample of ['02','04']){
    const p=await run(await tab(),sample);await registration(p);await atRev(p,1);
  }
  const [fresh,late]=(await list()).items;
  const p=await tab();await p.goto(base+'/followup');
  const release=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  t.after(()=>release.resolve());
  await p.route('**/api/followup/items/'+late.id,async route=>{
    const old=await route.fetch();started.resolve();await release.promise;await route.fulfill({response:old});
  });
  await p.click('[data-item="'+late.id+'"]');
  await started.promise;await p.click('#dismiss');
  await p.click('[data-item="'+fresh.id+'"]');await atRev(p,1);
  await p.fill('#note','这是第二个商品的草稿');
  const answer=p.waitForResponse(res=>res.url().endsWith('/items/'+late.id));
  release.resolve();await (await answer).finished();
  await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await p.innerText('#reference h3'),fresh.source.skuId);
  assert.equal(await p.inputValue('#note'),'这是第二个商品的草稿');
});
