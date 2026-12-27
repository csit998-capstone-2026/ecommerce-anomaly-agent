import {test,before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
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
  const peer=async(width=1280)=>{
    const second=await start(0);
    const origin='http://127.0.0.1:'+second.port;
    const c=await browser.newContext({timezoneId:'Asia/Shanghai',viewport:{width,height:820},reducedMotion:'reduce'});
    c.setDefaultTimeout(5500);
    c.on('weberror',e=>errors.push(e.error().message));
    c.on('request',r=>{if(!r.url().startsWith(origin+'/'))errors.push('unexpected peer origin')});
    t.after(()=>c.close());
    return {origin,p:await c.newPage()};
  };
  return {base,run,tab,list,peer,restart:async()=>{await initial.stop();await start(initial.port)}};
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

async function twoPrices(t:TestContext){
  const {base,list,tab}=await setup(t);
  const work=await tab();
  await work.goto(base+'/#workbench');
  await work.setInputFiles('#dataset-file','examples/two-price-gaps.json');
  await work.click('#run-button:enabled');
  await work.waitForSelector('#result-download[href]');
  const open=async(width:number)=>{
    const next=work.context().waitForEvent('page');
    await work.locator('#followup-register').press('Enter');
    const p=await next;
    await p.setViewportSize({width,height:776});
    await p.waitForSelector('#editor[open]');return p;
  };
  const first=await open(992);
  await registration(first);await atRev(first,1);
  for(const [date,price] of [['04','415'],['05','420']]){
    const last=await work.getAttribute('#result-download','href');
    if(!(await work.locator('#supplement-form').evaluate((e:any)=>e.open)))await work.click('#supplement-form summary');
    await work.fill('input[data-day="2024-11-'+date+'"][data-metric="price"]',price!);
    await work.fill('#supplement-source','门店周报');
    await work.fill('#supplement-updated','2024-11-27T10:00');
    await work.fill('#supplement-fetched','2024-11-27T11:00');
    await work.click('#revision-preview');await work.click('#revision-confirm');
    await work.waitForFunction(prev=>{
      const href=document.querySelector('#result-download')?.getAttribute('href');return !!href&&href!==prev;
    },last);
  }
  return {base,list,tab,first,open};
}

test('F15/F20/F21: preview before committing two corrections, dismiss, lose ACK and reject swapped middle record',async t=>{
  const {open,list}=await twoPrices(t);
  const a=await open(320);
  await a.waitForSelector('#sequence li');
  assert.equal(await a.locator('#sequence li').count(),2);
  assert.match(await a.innerText('#sequence'),/中间报告/);
  assert.match(await a.locator('#sequence li').first().innerText(),/2024-11-04.*售价/);
  assert.match(await a.locator('#sequence li').last().innerText(),/2024-11-05.*售价/);
  assert.equal(await a.locator('#sequence .patch').count(),2);
  assert.match(await a.innerText('#save'),/2 份补查/);
  assert.ok(await fits(a));await a.locator('#dismiss').press('Enter');
  assert.equal((await list()).items[0].revision,1);
  const b=await open(355);
  await b.waitForSelector('#sequence');
  const calls:string[]=[];
  await b.route('**/api/followup/items/*',async route=>{
    if(route.request().method()==='POST'){
      const cmd=route.request().postDataJSON();
      assert.equal(cmd.via.length,1);
      calls.push(cmd.inputVersion);await route.fetch();await route.abort('failed');
    }else{
      const res=await route.fetch();
      const data=await res.json();
      data.history[1].source.inputVersion=data.history[0].source.inputVersion;
      await route.fulfill({response:res,json:data});
    }
  },{times:2});
  await b.fill('#note','两天价格均已核实，等待活动说明');
  await b.locator('#save').press('Enter');
  await b.waitForSelector('#resolve-save:visible');
  await b.click('#resolve-save');
  await b.locator('#uncertain-text').filter({hasText:'不匹配'}).waitFor();
  assert.equal(await b.inputValue('#note'),'两天价格均已核实，等待活动说明');
  assert.ok(!await b.isVisible('#repeat'));
  await b.click('#resolve-save');await atRev(b,3);
  assert.match(await b.innerText('#entries'),/一并关联的中间报告/);
  assert.equal(await b.locator('#entries li').count(),3);
  assert.equal(calls.length,1);
  assert.equal((await list()).count,1);
  await b.locator('#dismiss').press('Enter');await b.click('#monitor summary');
  await b.locator('#runtime').filter({hasText:'一并关联 1 次 · 2 份补查'}).waitFor();
  assert.ok(await fits(b));
});

test('F19: another person changes the owner while a two-step review is open, no lost update or implicit submit',async t=>{
  const {first,list,open}=await twoPrices(t);
  const second=await open(385);
  await second.waitForSelector('#sequence');
  await second.fill('#note','保留此草稿，确认两份材料');
  await first.fill('#owner','小林');await first.fill('#note','已转交');await first.click('#save');
  await atRev(first,2);
  await second.click('#save');await second.waitForSelector('#conflict:visible');
  await second.click('#rebase');await atRev(second,2);
  assert.equal(await second.inputValue('#owner'),'小林');
  assert.equal(await second.inputValue('#note'),'保留此草稿，确认两份材料');
  assert.equal(await second.locator('#sequence li').count(),2);
  assert.match(await second.innerText('#sequence'),/2024-11-05.*售价/);
  assert.equal((await list()).items[0].revision,2);
  await second.click('#save');await atRev(second,4);
  assert.equal((await list()).items[0].revision,4);
});

test('F25: four adjusted days, three visible first, no price values in the preview or later stored summary',async t=>{
  const {base,tab,list}=await setup(t);
  const file=JSON.parse(await readFile('examples/two-price-gaps.json','utf8'));
  const days=['04','05','06','07'];
  for(const row of file.observations)if(row.metric==='price'&&days.some(d=>row.observedDate==='2024-11-'+d)){
    row.status='missing';row.value=null;row.sourceUpdatedAt=null;
  }
  const page=await tab(992);await page.goto(base+'/#workbench');
  await page.setInputFiles('#dataset-file',{name:'four.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(file))});
  await page.click('#run-button:enabled');
  const link=page.locator('#result-download[href]');await link.waitFor();
  const prev=await link.getAttribute('href');
  await page.click('#supplement-form summary');
  for(const day of days)await page.fill('input[data-day="2024-11-'+day+'"][data-metric="price"]','1937.25');
  await page.fill('#supplement-source','临时录入来源');
  await page.fill('#supplement-updated','2024-11-27T10:00');
  await page.fill('#supplement-fetched','2024-11-27T11:00');
  await page.click('#revision-preview');await page.click('#revision-confirm');
  await page.waitForFunction(old=>{
    const next=document.querySelector('#result-download')?.getAttribute('href');return !!next&&next!==old;
  },prev);
  const follow=await tab(320);
  await follow.goto(base+await page.getAttribute('#followup-register','href'));
  await follow.waitForSelector('.patch');
  assert.equal(await follow.locator('.patch:visible').count(),3);
  await follow.locator('#reference summary').press('Enter');
  assert.equal(await follow.locator('.patch:visible').count(),4);
  assert.ok(await fits(follow));assert.doesNotMatch(await follow.innerText('#reference'),/1937|临时录入来源/);
  await registration(follow);await atRev(follow,1);
  assert.equal(await follow.locator('.patch').count(),0);
  assert.ok(!JSON.stringify(await list()).includes('observedDate'));
});

const see=(p:Page,sel:string,hasText:string|RegExp)=>p.locator(sel).filter({hasText}).waitFor({state:'visible'});
const tick=async(p:Page,seconds=31,path='/api/followup/stats')=>{
  const next=p.waitForRequest(r=>r.url().endsWith(path));
  await p.clock.fastForward(seconds*1000);
  const res=await (await next).response();
  if(res)await res.finished();
  await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
};
async function planned(p:Page,owner:string,date:string){
  await p.fill('#owner',owner);await p.fill('#due',date);
  await p.fill('#note','请核对商品销量');await p.click('#save');await atRev(p,1);
}

test('F39/F43/F45: midnight while offline updates quick filters with an editor open and no write',async t=>{
  const {run,tab,peer}=await setup(t);
  const a=await run(await tab(),'02');await planned(a,'甲','2026-12-27');
  const b=await run(await tab(),'04');await planned(b,'乙','2026-12-28');
  const z=await run(await tab(),'gap');await planned(z,'丁','2026-12-27');
  for(const n of [2,3]){
    if(n===3)await z.selectOption('#action','finish');
    await z.fill('#note','记下结果');await z.click('#save');await atRev(z,n);
  }
  const {origin,p}=await peer(340);const posts:string[]=[];
  p.on('request',r=>{if(r.method()!=='GET')posts.push(r.method())});
  await p.clock.install({time:new Date('2026-12-27T15:59:50Z')});
  await p.goto(origin+'/followup');await see(p,'#quick-open b','2');
  await p.click('#quick-today');await p.fill('#search','甲');
  await p.click('#items [data-item]');await atRev(p,1);
  await p.fill('#note','明早继续确认');await p.context().setOffline(true);
  await p.clock.fastForward(14000);
  await see(p,'#desk-date','2026-12-28');
  for(const [k,n] of Object.entries({open:2,today:1,late:1,closed:1}))assert.equal(await p.textContent('#quick-'+k+' b'),String(n));
  assert.equal(await p.inputValue('#note'),'明早继续确认');
  assert.equal(await p.inputValue('#search'),'甲');
  assert.equal(await p.inputValue('#time'),'today');
  assert.equal(await p.locator('#items button').count(),0);
  await tick(p);await see(p,'#read-health',/暂时|中断/);
  await p.context().setOffline(false);await tick(p,31,'/api/followup');
  await p.waitForSelector('#read-health',{state:'hidden'});
  assert.equal(await p.inputValue('#note'),'明早继续确认');
  p.once('dialog',d=>d.accept());await p.click('#dismiss');
  await p.locator('#empty button').press('Enter');await see(p,'#items','乙');
  await p.click('#quick-today');assert.equal(await p.locator('#items button').count(),1);
  assert.match(await p.innerText('#items'),/乙/);assert.ok(await fits(p));assert.deepEqual(posts,[]);
});

test('F40/F42/F44: two local ports share progress, unchanged probes preserve focus, never replace an active draft',async t=>{
  const {run,tab,peer,list}=await setup(t);
  const {p,origin}=await peer(335);
  const methods:string[]=[];
  p.on('request',r=>{if(r.url().includes('/api/followup'))methods.push(r.method()+' '+r.url().slice(origin.length))});
  await p.clock.install();await p.goto(origin+'/followup');await see(p,'#empty','没有跟进事项');
  const a=await run(await tab(),'02');await registration(a);await atRev(a,1);
  await tick(p);await see(p,'#items','小赵');
  const open=p.locator('#items button').first();await open.focus();
  await tick(p);
  assert.ok(await open.evaluate(b=>b===document.activeElement));
  assert.equal(methods.filter(v=>v==='GET /api/followup').length,2);
  await open.press('Enter');await atRev(p,1);
  await p.fill('#due','2028-02-29');await p.fill('#note','保留这个草稿');
  await a.fill('#owner','小方');await a.fill('#note','已核对活动');await a.click('#save');await atRev(a,2);
  await tick(p);await see(p,'#new-revision',/小方.+第 2 版/);
  assert.equal(await p.inputValue('#note'),'保留这个草稿');
  assert.ok(await p.locator('#note').evaluate(el=>document.activeElement===el));
  await a.selectOption('#action','finish');await a.fill('#note','核实结束');await a.click('#save');await atRev(a,3);
  await tick(p);await see(p,'#new-revision',/第 3 版.+办结/);
  assert.ok(await fits(p));
  await p.locator('#load-revision').press('Enter');await atRev(p,3);
  assert.equal(await p.inputValue('#action'),'reopen');assert.equal(await p.inputValue('#owner'),'小方');
  assert.equal(await p.inputValue('#due'),'2028-02-29');assert.equal(await p.inputValue('#note'),'保留这个草稿');
  assert.ok(!await p.isVisible('#new-revision'));assert.ok(await fits(p));
  assert.equal((await list()).items[0].revision,3);
  assert.equal(methods.some(v=>v.startsWith('POST')),false);
});

test('F41/F43/F46: a stale or malformed list or runtime cannot replace a verified view',async t=>{
  const {run,tab,base,list}=await setup(t);
  const a=await run(await tab(),'04');await registration(a);await atRev(a,1);
  const old=await list();
  await a.fill('#note','刚确认过的数值');await a.click('#save');await atRev(a,2);
  const fresh=await list();
  const p=await tab();await p.goto(base+'/followup');await see(p,'#items','刚确认过');
  await p.click('#monitor summary');await see(p,'#runtime','共 2 条');
  for(const payload of [old,{count:0,items:[]},{count:2,items:[...fresh.items,...fresh.items]},
    {count:1,items:[{...fresh.items[0],note:'同版被替换'}]}]){
    await p.route('**/api/followup',r=>r.fulfill({json:payload}),{times:1});
    await p.click('#refresh');await see(p,'#read-health',/台账/);
    assert.match(await p.textContent('#items')??'',/刚确认过/);
    await p.click('#refresh');await p.waitForSelector('#read-health',{state:'hidden'});
  }
  await p.route('**/api/followup/stats',r=>r.fulfill({json:{totals:{items:1,events:999,closed:0}}}));
  await p.click('#refresh');await see(p,'#read-health',/台账/);
  assert.doesNotMatch(await p.innerText('#runtime'),/999|共 2 条/);
  await p.unroute('**/api/followup/stats');
  await p.click('#refresh');await see(p,'#runtime','共 2 条');
  assert.equal(await p.isVisible('#read-health'),false);
});

test('F40/F44: pause timers when hidden, refresh on return and discard a late read after a manual refresh',async t=>{
  const {run,tab,peer}=await setup(t);
  const a=await run(await tab(),'02');await registration(a);await atRev(a,1);
  const {origin,p}=await peer();
  const calls:string[]=[];
  p.on('request',r=>{if(r.url().includes('/api/followup'))calls.push(r.url().slice(origin.length))});
  await p.clock.install();await p.goto(origin+'/followup');await see(p,'#items','小赵');
  const visible=async(value:boolean)=>p.evaluate(shown=>{
    Object.defineProperty(document,'hidden',{configurable:true,get:()=>!shown});
    document.dispatchEvent(new Event('visibilitychange'));
  },value);
  await visible(false);await p.clock.fastForward(90000);
  await a.fill('#note','开始处理订单');await a.click('#save');await atRev(a,2);
  assert.deepEqual(calls,['/api/followup']);
  await visible(true);await see(p,'#items','开始处理订单');
  const gate=Promise.withResolvers<void>(),ready=Promise.withResolvers<void>();
  t.after(()=>gate.resolve());
  await p.route('**/api/followup/stats',async r=>{
    const response=await r.fetch();
    ready.resolve();await gate.promise;await r.fulfill({response});
  },{times:1});
  const answer=p.waitForResponse(r=>r.url().endsWith('/stats'));
  await p.click('#monitor summary');await ready.promise;
  await p.clock.fastForward(31000);
  assert.equal(calls.filter(s=>s.endsWith('/stats')).length,1);
  await a.fill('#note','有另一份进展');await a.click('#save');await atRev(a,3);
  await p.click('#refresh');await see(p,'#runtime','共 3 条');
  gate.resolve();await (await answer).finished();
  await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.match(await p.innerText('#items'),/有另一份进展/);
  assert.match(await p.innerText('#runtime'),/共 3 条/);
  assert.equal(await p.isVisible('#read-health'),false);
});

test('F41/F42: observing a revised source is not permission to change item history or drop an ongoing draft',async t=>{
  const {run,tab,peer}=await setup(t);
  const a=await run(await tab(),'04');await registration(a);await atRev(a,1);
  const {origin,p}=await peer();
  await p.clock.install();await p.goto(origin+'/followup');await see(p,'#items','小赵');
  await p.click('#items button');await atRev(p,1);await p.fill('#note','继续整理上次活动细节');
  await a.fill('#note','刚核实');await a.click('#save');await atRev(a,2);
  await tick(p);await see(p,'#new-revision','第 2 版');
  await p.route('**/api/followup/items/*',async r=>{
    const res=await r.fetch(),data=await res.json();
    data.history[0].note='此前登记被改动';
    await r.fulfill({response:res,json:data});
  },{times:1});
  await p.click('#load-revision');await see(p,'#feedback',/台账/);
  assert.equal(await p.inputValue('#note'),'继续整理上次活动细节');
  assert.doesNotMatch(await p.innerText('#entries'),/被改动/);
  await p.click('#load-revision');await atRev(p,2);
  assert.equal(await p.inputValue('#note'),'继续整理上次活动细节');
});

test('F50: an already known update is reviewed without a POST and a read-only rebase does not manufacture a draft',async t=>{
  const {run,tab,peer,list}=await setup(t);
  const a=await run(await tab(),'02');await registration(a);await atRev(a,1);
  const {origin,p}=await peer();
  const writes:string[]=[],dialogs:string[]=[];
  p.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname)});
  p.on('dialog',async d=>{dialogs.push(d.type());await d.accept()});
  await p.clock.install();await p.goto(origin+'/followup');await see(p,'#items','小赵');
  await p.click('#items button');await atRev(p,1);
  await a.fill('#note','开始核对价格');await a.click('#save');await atRev(a,2);
  await tick(p);await see(p,'#new-revision','第 2 版');
  await p.click('#load-revision');await atRev(p,2);await p.click('#dismiss');
  assert.deepEqual(dialogs,[]);
  await p.click('#items button');await atRev(p,2);
  await p.fill('#note','保留我的说明');
  await a.fill('#note','另一个人核实了活动时间');await a.click('#save');await atRev(a,3);
  await tick(p);await see(p,'#new-revision','第 3 版');
  await p.fill('#note','保留我的最新说明');
  assert.equal(await p.innerText('#save'),'核对更新');
  await p.click('#save');await see(p,'#conflict','另一个人核实了活动时间');
  assert.deepEqual(writes,[]);
  await p.click('#rebase');await atRev(p,3);
  assert.equal(await p.inputValue('#note'),'保留我的最新说明');
  assert.equal(await p.innerText('#save'),'补充记录');
  await p.click('#save');await atRev(p,4);
  assert.equal(writes.length,1);
  assert.equal((await list()).items[0].revision,4);
});
