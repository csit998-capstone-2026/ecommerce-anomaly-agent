import {test,before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium,type Browser,type Page} from 'playwright-core';
import {localTokenizer} from '../src/experiments/replay.ts';
import {createDesk} from '../scripts/followup/server.ts';
const source=pathToFileURL(resolve('offline/diagnose.html')).href;
let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
async function page(t:TestContext,width:number,service=false){
  let address=source;
  if(service){
    const folder=await mkdtemp(join(tmpdir(),'walk-view-'));
    const app=createDesk(folder,{contextTokenCounter:await localTokenizer()});
    t.after(async()=>{await app.shutdown();await rm(folder,{recursive:true,force:true})});
    app.listen(0,'127.0.0.1');await once(app,'listening');
    const addr=app.address();assert.ok(addr&&typeof addr!=='string');
    address='http://127.0.0.1:'+addr.port+'/#workbench';
  }
  const p=await browser.newPage({offline:!service,viewport:{width,height:820},reducedMotion:'reduce',timezoneId:'Asia/Shanghai'});
  const issues:string[]=[],reads:string[]=[],writes:string[]=[];
  p.setDefaultTimeout(7000);
  p.on('pageerror',e=>issues.push(e.message.slice(0,120)));
  p.on('request',r=>{
    if(r.url().endsWith('/report'))reads.push(r.url());
    if(r.method()!=='GET')writes.push(r.method());
    if(!r.url().startsWith('blob:')&&r.url()!==source&&
       !(service&&r.url().startsWith(new URL(address).origin+'/')))issues.push('unexpected destination');
  });
  t.after(async()=>{await p.close();assert.deepEqual(issues,[])});
  await p.goto(address);
  if(service)await p.waitForSelector('#dataset-file:enabled',{state:'attached'});
  return {p,reads,writes,address};
}
const demo=(n:string)=>'data/mock-v1/files/examples/sample-'+n+'.json';
const press=(p:Page,id:string)=>p.locator('#'+id).press('Enter');
const txt=(p:Page,id:string)=>p.locator('#'+id).innerText();
const fit=async(p:Page)=>{
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
  assert.ok(await p.locator('#walk-report').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
};
async function fromDisk(p:Page,key:string){
  await press(p,key);await p.waitForSelector('#report');await p.locator('#operations > summary').press('Enter');
}
async function upload(p:Page,path:string){
  const last=await p.getAttribute('#result-download','href');
  await p.setInputFiles('#dataset-file',path);await p.click('#run-button:enabled');
  await p.waitForFunction(prev=>{
    const next=document.querySelector('#result-download')?.getAttribute('href');return !!next&&next!==prev;
  },last);
  await p.waitForSelector('#walk-toggle');
}
async function download(p:Page){
  const d=p.waitForEvent('download');
  await press(p,'download-report');
  return readFile(await (await d).path(),'utf8');
}
async function checkExample(p:Page,service=false){
  await press(p,'walk-toggle');await p.waitForSelector('#walk-stage');
  assert.match(await txt(p,'walk-title'),/初判/);
  assert.match(await txt(p,'walk-why'),/有访客但成交归零/);
  assert.match(await txt(p,'walk-forward'),/库存/);
  assert.equal(await p.locator('#walk-candidates > details').count(),4);
  assert.match(await txt(p,'walk-stockout'),/暂无证据/);
  assert.match(await txt(p,'walk-traffic_decline'),/支持 1/);
  await press(p,'walk-stockout');await fit(p);
  assert.match(await txt(p,'walk-candidates'),/尚无|暂无|还没有/);
  assert.doesNotMatch(await txt(p,'walk-candidates'),/2025-06-01|后续加重/);
  await press(p,'walk-read-toggle');
  assert.match(await txt(p,'walk-reads'),/销量[\s\S]*28 条[\s\S]*访客[\s\S]*21 条/);
  assert.match(await txt(p,'walk-reads'),/并行|同时/);
  await press(p,'walk-forward');
  assert.match(await txt(p,'walk-title'),/库存/);assert.match(await txt(p,'walk-why'),/后续/);
  assert.equal(await p.locator('#walk-candidates details[open]').count(),0);
  await press(p,'walk-stockout');await fit(p);
  const details=await p.locator('#walk-candidates details[open]').innerText();
  assert.match(await txt(p,'walk-stockout'),/支持 2.*反证 1/s);
  assert.match(details,/0\.2 − 0\.8 \+ 1 = 0\.4/);
  assert.ok(await p.locator('#walk-candidates details[open] time').evaluateAll(list=>list.length===6&&list.every(e=>e.getClientRects().length===1)));
  assert.doesNotMatch(await txt(p,'walk-why'),/；/);
  for(const word of ['0.4','+0.2','−0.8','+1','2025-05-28','2025-06-01','强度','时序',service?'摘要':'全文'])assert.ok(details.includes(word),word);
  assert.match(await txt(p,'walk-context'),service?/805[\s\S]*未重新分词/:/641[\s\S]*估算/);
  assert.match(await txt(p,'walk-total'),/3 次[\s\S]*70 条/);
  await press(p,'walk-back');assert.match(await txt(p,'walk-title'),/初判/);
  assert.ok(await p.isHidden('#walk-context'));
  await press(p,'walk-step-2');
  assert.equal(await p.locator('#walk-step-2').getAttribute('aria-pressed'),'true');
  await press(p,'walk-toggle');assert.equal(await p.locator('#walk-stage').textContent(),'');
}
for(const width of [320,1280])test('D01–05/D10–11 the same cause changes between two fully checked steps at '+width,async t=>{
  const {p,writes,reads}=await page(t,width);
  await fromDisk(p,'example2');
  await p.fill('#question','这条草稿不应该丢失');
  const first=await download(p);
  await checkExample(p);
  assert.equal(await p.inputValue('#question'),'这条草稿不应该丢失');
  assert.equal(await download(p),first);
  assert.deepEqual(writes,[]);assert.deepEqual(reads,[]);
  await p.click('#clear');await press(p,'example4');await p.waitForSelector('#report');
  assert.equal(await p.locator('#walk-stage').textContent(),'');
});
for(const width of [320,1280])test('D01/D11 workbench on demand uses one report GET and no extra business reads at '+width,async t=>{
  const {p,writes,reads,address}=await page(t,width,true);
  await upload(p,demo('02'));
  const stats=async()=>(await fetch(new URL('/api/operations',address))).json();
  const before=await stats(),n=writes.length;
  assert.equal(reads.length,0);
  await checkExample(p,true);
  assert.equal(reads.length,1);assert.equal(writes.length,n);
  const after=await stats();
  assert.equal(after.adapters.calls,before.adapters.calls);assert.equal(after.counts.accepted,before.counts.accepted);
  await upload(p,'examples/stock-gap.json');
  await p.locator('#supplement-form > summary').click();
  const first=p.locator('.review-entries input').first();
  await first.fill('17');await press(p,'walk-toggle');await p.waitForSelector('#walk-stage');
  assert.equal(await p.locator('#walk-steps button').count(),3);
  await press(p,'walk-step-3');
  assert.match(await txt(p,'walk-why'),/暂不能/);
  assert.equal(await first.inputValue(),'17');
  await p.click('[data-view="experiments"]');await p.waitForSelector('#view-experiments');
  await p.click('[data-view="workbench"]');await p.waitForSelector('#walk-toggle');
  assert.equal(await p.locator('#walk-stage').textContent(),'');
  assert.equal(await first.inputValue(),'17');
});
test('D03–08 archived screening, stale repeat, normal and forged intermediate decision',async t=>{
  const {p}=await page(t,390);
  await fromDisk(p,'example2');
  const archive=JSON.parse(await download(p));
  await p.click('#clear');
  archive.trace[8].detail='Unexpected user-controlled text';
  await p.setInputFiles('#saved-file',{name:'old.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(archive))});
  await p.waitForSelector('#report');
  await p.locator('#operations > summary').click();await press(p,'walk-toggle');
  await p.locator('#walk-status').filter({hasText:/复算/}).waitFor();
  await p.waitForSelector('#walk-retry');
  assert.equal(await p.locator('#walk-stage').textContent(),'');
  assert.doesNotMatch(await txt(p,'operations'),/Unexpected/);
  for(const kind of ['normal','stale']){
    await p.click('#clear');
    const d=JSON.parse(await readFile(demo('02'),'utf8'));
    for(const row of d.observations)if(row.metric==='units_sold'){
      if(kind==='normal')row.value=110;else row.sourceUpdatedAt='2023-01-01T10:00:00Z';
    }
    await p.setInputFiles('#input-file',{name:'x.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(d))});
    await p.waitForSelector('#confirm');await p.click('#run');
    await p.waitForSelector('#report');await p.locator('#operations > summary').click();await press(p,'walk-toggle');
    await p.waitForSelector('#walk-stage');assert.equal(await p.locator('#walk-candidates details').count(),0);
    if(kind==='normal')assert.match(await txt(p,'walk-why'),/阈值/);
    else{
      await press(p,'walk-forward');await press(p,'walk-read-toggle');
      assert.match(await txt(p,'walk-reads'),/复查[\s\S]*28 条[\s\S]*过期/);
      assert.match(await txt(p,'walk-total'),/77 条[\s\S]*49 条/);
    }
    await fit(p);
  }
});

test('D08 close and reopen, second product and late HTTP are isolated, explicit recovery remains readable',async t=>{
  const {p}=await page(t,1000,true);
  await upload(p,demo('02'));
  let reply!:()=>void,arrive!:()=>void,n=0;
  const gate=new Promise<void>(ok=>reply=ok),ready=new Promise<void>(ok=>arrive=ok);
  await p.route('**/api/runs/*/report',async route=>{
    n++;
    if(n===1){const r=await route.fetch();arrive();await gate;return route.fulfill({response:r}).catch(()=>{})}
    if(n===2)return route.abort('failed');
    return route.continue();
  });
  await press(p,'walk-toggle');
  await Promise.race([ready,p.waitForTimeout(4500).then(()=>{throw Error('No explicit read')})]);
  await press(p,'walk-stop');await upload(p,demo('03'));reply();
  await press(p,'walk-toggle');await p.waitForSelector('#walk-retry');
  assert.equal(await p.locator('#walk-stage').textContent(),'');
  await press(p,'walk-retry');await p.waitForSelector('#walk-stage');
  assert.equal(await p.locator('#walk-steps button').count(),5);
  await press(p,'walk-step-5');assert.match(await txt(p,'walk-why'),/支付转化/);
  assert.equal(n,3);
});
test('D08 close operations mid-replay in the portable app, then read a saved report offline',async t=>{
  const {p}=await page(t,880);
  await fromDisk(p,'example2');const raw=await download(p);
  await p.evaluate(()=>{
    const Real=Worker;
    (window as any).Worker=class extends Real{
      constructor(...args:any[]){
        super(args[0]);this.addEventListener('message',event=>{
          if(!event.data?.data?.rounds||(window as any).late)return;
          event.stopImmediatePropagation();
          (window as any).late=()=>this.dispatchEvent(new MessageEvent('message',{data:event.data}));
        });
      }
    };
  });
  await press(p,'walk-toggle');await p.waitForFunction(()=>!!(window as any).late);
  await p.locator('#operations > summary').click();
  await p.evaluate(()=>(window as any).late());
  await p.locator('#operations > summary').click();
  assert.equal(await p.locator('#walk-stage').textContent(),'');assert.ok(!await p.isVisible('#walk-stop'));
  await p.click('#clear');
  await p.setInputFiles('#saved-file',{name:'previous.json',mimeType:'application/json',buffer:Buffer.from(raw)});
  await p.waitForSelector('#report');await p.locator('#operations > summary').click();
  await checkExample(p);
});
