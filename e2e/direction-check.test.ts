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
import {examples,type Scenario} from '../scripts/direction/generate.ts';
const offline=pathToFileURL(resolve('offline/direction-review.html')).href;
let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
async function setup(t:TestContext){
  const folder=await mkdtemp(join(tmpdir(),'direction-view-'));
  const service=createDesk(folder,{contextTokenCounter:await localTokenizer()});
  t.after(async()=>{await service.shutdown();await rm(folder,{recursive:true,force:true})});
  service.listen(0,'127.0.0.1');await once(service,'listening');
  const addr=service.address();assert.ok(addr&&typeof addr!=='string');
  const base='http://127.0.0.1:'+addr.port;
  const ctx=await browser.newContext({reducedMotion:'reduce',acceptDownloads:true,viewport:{width:1270,height:820}});
  ctx.setDefaultTimeout(6400);
  const errors:string[]=[];
  ctx.on('weberror',e=>errors.push(e.error().message));
  ctx.on('request',r=>{if(!r.url().startsWith(base+'/')&&r.url()!==offline&&!r.url().startsWith('blob:'))errors.push('Non-local request')});
  t.after(async()=>{await ctx.close();assert.deepEqual(errors,[])});
  return {ctx,base,p:await ctx.newPage()};
}
const see=(p:Page,sel:string,hasText:string|RegExp)=>p.locator(sel).filter({hasText}).waitFor({state:'visible'});
const fits=(p:Page)=>p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1);
function file(obj:unknown){return {name:'exercise.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(obj))}}
const pick=(product:number,name:Scenario)=>examples('confirmation',product).find(r=>r.answer.scenario===name)!.input;
async function run(p:Page,data:unknown){
  const prev=await p.getAttribute('#result-download','href');
  await p.setInputFiles('#dataset-file',file(data));
  await p.click('#run-button:enabled');
  await p.waitForFunction(last=>{
    const next=document.querySelector('#result-download')?.getAttribute('href');return !!next&&next!==last;
  },prev);
  return new URL((await p.getAttribute('#result-download','href'))!,p.url()).pathname;
}
test('D27/D28: no prefetch, bind the expansion to a real task and reuse the read, switching product closes it',async t=>{
  const {p,base}=await setup(t);
  const reads:string[]=[],posts:string[]=[];
  p.on('request',r=>{
    if(r.url().endsWith('/report'))reads.push(r.url());
    if(r.method()==='POST')posts.push(r.url());
  });
  await p.goto(base+'/#workbench');
  const href=await run(p,pick(2,'joint'));
  const button=p.locator('#direction-review > summary');
  await button.waitFor();assert.equal(reads.length,0);const n=posts.length;
  const original=await p.innerText('#next-step');
  await button.press('Enter');await see(p,'.dr-outcome','渠道');
  assert.match(await p.innerText('#direction-review'),/44\.5%/);
  await p.locator('#direction-review .dr-steps summary').press('Enter');
  assert.equal(await p.locator('.dr-steps li').count(),7);
  await button.press('Space');await button.press('Enter');
  assert.deepEqual(reads,[base+href]);assert.equal(posts.length,n);
  assert.equal(await p.innerText('#next-step'),original);
  assert.ok(await p.isVisible('#followup-register'));
  await p.setViewportSize({width:320,height:754});
  assert.ok(await fits(p));
  await run(p,pick(0,'late6'));
  assert.equal(await p.locator('#direction-review[open]').count(),0);
  assert.equal(await p.locator('.dr-outcome').count(),0);
  await p.click('#direction-review > summary');await see(p,'.dr-outcome','到货');
  assert.match(await p.innerText('#direction-review'),/56\.72/);
  assert.ok(await fits(p));
  const count=await (await fetch(base+'/api/followup',{headers:{'X-Followup':'1'}})).json();
  assert.equal(count.count,0);
});
test('D28/D34: a stale response, a wrong version and failure stay isolated, explicit retry is read-only',async t=>{
  const {p,base}=await setup(t);
  await p.goto(base+'/#workbench');
  const path=await run(p,pick(0,'late6'));
  const hold=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  t.after(()=>hold.resolve());
  await p.route(base+path,async r=>{
    const old=await r.fetch();started.resolve();await hold.promise;await r.fulfill({response:old}).catch(()=>{});
  },{times:1});
  await p.click('#direction-review > summary');await started.promise;
  const next=await run(p,pick(2,'joint'));hold.resolve();
  const retry=p.locator('#direction-review .dr-retry');
  for(const key of ['runId','inputVersion','skuId','anomalyWindow','failure']){
    await p.route(base+next,async r=>{
      if(key==='failure')return r.abort('failed');
      const resp=await r.fetch(),data=await resp.json();
      if(key==='skuId')data.diagnosisCase.skuId='another';
      else if(key==='anomalyWindow')data.diagnosisCase.anomalyWindow.start='2025-01-01';
      else data[key]=key==='runId'?'run-71e4f9ff-7f39-4d9f-ab35-c8ab344b79c7':'a'.repeat(64);
      await r.fulfill({response:resp,json:data});
    },{times:1});
    const req=p.waitForRequest(base+next);
    if(key==='runId')await p.click('#direction-review > summary');
    else await retry.press('Enter');
    await req;await retry.waitFor();assert.equal(await p.locator('.dr-outcome').count(),0);
  }
  await retry.press('Enter');await see(p,'.dr-outcome','渠道');
  assert.doesNotMatch(await p.innerText('#direction-review'),/56\.72/);
  await p.selectOption('#demo-sample','04');await p.click('#demo-run');
  await p.waitForSelector('#result-overview[data-outcome="uncertain"]');
  assert.equal(await p.isVisible('#direction-review'),false);
});
test('D29–D34: six local exercises, keyboard navigation, an actual report and independent experiment counts',async t=>{
  const {ctx,p,base}=await setup(t);
  await p.goto(offline);
  const choices=p.locator('[data-example]');
  assert.equal(await choices.count(),6);
  for(const [i,words] of [/渠道/,/到货/,/渠道/,/订单/,/复供/,/未触发/].entries()){
    await choices.nth(i).press('Enter');await see(p,'.dr-outcome',words);
    assert.equal(await p.locator('.dr-daily li').count(),14);
    assert.equal(await p.locator('.dr-steps li').count(),7);
    const field=p.locator('.dr-scrub');
    await field.press('Home');
    const first=await p.innerText('.dr-current');await field.press('ArrowRight');assert.notEqual(await p.innerText('.dr-current'),first);
    if(i===2){await p.click('#dr-truth summary');assert.match(await p.innerText('#dr-truth'),/漏答/)}
  }
  await choices.first().press('Enter');
  const dl=p.waitForEvent('download');await p.click('#dr-download');
  const fileOnDisk=await (await dl).path();
  const blob=JSON.parse(await readFile(fileOnDisk!,'utf8'));assert.deepEqual(blob,pick(2,'joint'));
  await p.setViewportSize({width:320,height:755});
  await p.click('.dr-steps summary');await p.click('.dr-daily summary');assert.ok(await fits(p));
  await p.locator('#dr-results').press('Enter');await see(p,'#dr-study','3,240');
  assert.match(await p.innerText('#dr-study'),/2,190/);assert.match(await p.innerText('#dr-study'),/621/);
  assert.ok(await fits(p));await p.selectOption('#dr-target','loose');await see(p,'#dr-study','2,209');
  await p.click('#dr-review');
  assert.ok(await p.isVisible('#dr-instructions'));
  assert.match(await p.innerText('#dr-instructions'),/本页读取/);
  assert.match(await p.innerText('#dr-instructions'),/12 MiB/);
  assert.equal(await p.isVisible('#dr-clear'),false);
  const live=await ctx.newPage();await live.goto(base+'/#workbench');
  const href=await run(live,blob),report=await (await fetch(base+href)).json();
  report.diagnosisCase.skuId='<img src=x onerror=alert(1)>';
  for(const r of report.observations)r.skuId=report.diagnosisCase.skuId;
  await p.setInputFiles('#dr-file',file(report));
  await see(p,'#dr-product','<img src=x');await see(p,'.dr-outcome','渠道');
  assert.equal(await p.locator('#dr-product img').count(),0);
  assert.equal(await p.isVisible('#dr-truth'),false);assert.equal(await p.isVisible('#dr-download'),false);
  assert.ok(await fits(p));
  assert.equal(p.url(),offline);
  await p.locator('#dr-clear').press('Enter');
  assert.equal(await p.isVisible('#dr-clear'),false);
  assert.equal(await choices.first().evaluate(n=>n===document.activeElement),true);
  assert.ok(await p.isVisible('#dr-download'));
  assert.doesNotMatch(await p.innerText('body'),/<img src=x/);
  assert.ok(await fits(p));
  assert.equal(await p.evaluate(()=>performance.getEntriesByType('resource').filter(x=>x.name.startsWith('http')).length),0);
});
test('D29: failed, oversized and late uploads do not retain an older product or leak a worked answer',async t=>{
  const {p}=await setup(t);await p.goto(offline);
  for(const data of [file(pick(2,'joint')),{...file({}),buffer:Buffer.alloc(12*1024*1024+1)}]){
    await p.setInputFiles('#dr-file',data);
    await see(p,'#dr-error',/报告|12/);
    assert.equal(await p.isVisible('#dr-truth'),false);
    assert.equal(await p.locator('.dr-outcome').count(),0);
    await p.locator('[data-example]').first().press('Enter');await see(p,'.dr-outcome','渠道');
  }
  await p.evaluate(()=>{
    File.prototype.text=()=>new Promise(resolve=>{(window as any).finishFile=()=>resolve('{')});
  });
  await p.setInputFiles('#dr-file',file({}));
  await p.waitForFunction(()=>typeof (window as any).finishFile==='function');
  await p.locator('[data-example]').nth(1).press('Enter');await p.evaluate(()=>(window as any).finishFile());
  await see(p,'.dr-outcome','到货');assert.equal(await p.isVisible('#dr-error'),false);
});
