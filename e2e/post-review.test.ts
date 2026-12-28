import {test,before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {chromium,type Browser,type Page} from 'playwright-core';
import {createDesk} from '../scripts/followup/server.ts';

const offline=pathToFileURL(resolve('offline/sales-review.html')).href;
const saved=JSON.parse(await readFile('examples/saved-round.json','utf8')).data.rows[1].report;
const csv=await readFile('examples/store-after.csv','utf8');
const file=(text:string,name='later.csv')=>({name,mimeType:name.endsWith('.json')?'application/json':'text/csv',buffer:Buffer.from(text)});
const hit=(p:Page,id:string,value:string|RegExp)=>p.locator('#post-'+id).filter({hasText:value}).waitFor({state:'visible'});
const visible=(p:Page,key:string)=>p.locator('#post-'+key).isVisible();
const choose=(p:Page,text:string)=>p.setInputFiles('#post-daily',file(text));
const openSaved=(p:Page,r=saved)=>p.setInputFiles('#post-report',file(JSON.stringify(r),'archive.json'));
async function compare(p:Page){
  await p.check('#post-confirm');
  await p.click('#post-run');
}
const fits=(p:Page)=>p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
  [...document.querySelectorAll<HTMLElement>('#post-dialog[open],.ps-card,.ps-week,.ps-shell')].every(el=>!el.clientWidth||el.scrollWidth<=el.clientWidth+1));
let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
async function workspace(t:TestContext,live=false){
  const ctx=await browser.newContext({acceptDownloads:true,viewport:{width:1280,height:850},reducedMotion:'reduce',
    timezoneId:'Asia/Shanghai'});
  ctx.setDefaultTimeout(7000);
  const p=await ctx.newPage(),errors:string[]=[],changes:string[]=[],reads:string[]=[];
  let url=offline;
  if(live){
    const dir=await mkdtemp(join(tmpdir(),'sales-revisit-'));
    const app=createDesk(dir);
    t.after(async()=>{await app.shutdown();await rm(dir,{recursive:true,force:true})});
    app.listen(0,'127.0.0.1');await once(app,'listening');
    const addr=app.address();assert.ok(addr&&typeof addr==='object');
    url='http://127.0.0.1:'+addr.port+'/#workbench';
  }
  ctx.on('weberror',e=>errors.push(e.error().message));
  ctx.on('request',r=>{
    if(r.method()!=='GET')changes.push(r.url());
    if(r.url().endsWith('/report'))reads.push(r.url());
    if(r.url()!==url&&(url===offline||!r.url().startsWith(new URL(url).origin+'/')))errors.push('external access');
  });
  t.after(async()=>{await ctx.close();assert.deepEqual(errors,[])});
  await p.goto(url);
  return {ctx,p,url,reads,changes};
}
test('W06/W08–10: offline keyboard, a fragile week, rescheduled review, an incomplete week and print scope',async t=>{
  const {p,changes}=await workspace(t);
  await p.locator('#post-demo').press('Enter');
  await hit(p,'scope','保温壶-02');await hit(p,'coverage','其他');
  assert.equal(await p.isDisabled('#post-run'),true);
  await compare(p);await hit(p,'result','2026-02-18');
  assert.match(await p.innerText('#post-result'),/384/);
  assert.match(await p.innerText('#post-result'),/397/);
  assert.match(await p.innerText('#post-result'),/276/);
  assert.match(await p.innerText('#post-result'),/单日|一天/);
  assert.ok(await fits(p));await p.setViewportSize({width:320,height:744});assert.ok(await fits(p));
  await p.locator('#post-details summary').press('Enter');
  assert.equal(await p.locator('#post-details tbody tr').count(),14);assert.ok(await fits(p));
  await p.fill('#post-start','2026-02-22');
  assert.equal(await visible(p,'result'),false);assert.equal(await p.isChecked('#post-confirm'),false);
  await compare(p);await hit(p,'result','两周');assert.equal(await p.getAttribute('#post-result','data-status'),'steady');
  await hit(p,'result','不预测后续销量');await hit(p,'result','不会自动办结');
  await hit(p,'result','按计划核对下一周');
  await p.emulateMedia({media:'print'});await p.evaluate(()=>dispatchEvent(new Event('beforeprint')));
  for(const s of ['不预测后续销量','不会自动办结','按计划核对下一周'])await hit(p,'paper',s);
  await p.evaluate(()=>dispatchEvent(new Event('afterprint')));await p.emulateMedia({media:'screen'});
  await p.fill('#post-settled','2026-03-05');await compare(p);await hit(p,'result','2026-03-07');
  assert.equal(await p.getAttribute('#post-result','data-status'),'waiting');
  await p.emulateMedia({media:'print'});await p.evaluate(()=>dispatchEvent(new Event('beforeprint')));
  await hit(p,'paper','2026-03-07');await hit(p,'paper','不预测后续销量');
  assert.doesNotMatch(await p.innerText('body'),/选择日报|换一份|晨光杯/);
  await p.evaluate(()=>dispatchEvent(new Event('afterprint')));await p.emulateMedia({media:'screen'});
  await p.click('#post-reset');assert.equal(await visible(p,'result'),false);
  assert.deepEqual(changes,[]);
});
test('W06/W07/W09: archived input works without any live run, wrong overlap and report swaps clear the result',async t=>{
  const {p,reads,changes}=await workspace(t,true);
  await p.click('#post-from-saved');
  await openSaved(p);await hit(p,'scope','保温壶');
  await choose(p,csv);await hit(p,'coverage','其他');await compare(p);
  await hit(p,'result','2026-02-18');
  await choose(p,csv.replace('02-14,46','02-14,45'));await hit(p,'status','2026-02-14');
  assert.equal(await visible(p,'result'),false);assert.equal(await visible(p,'confirm'),false);
  await choose(p,csv.replaceAll('保温壶-02','错商品'));await hit(p,'status','SKU');
  await choose(p,csv);await hit(p,'coverage','其他');await compare(p);
  await openSaved(p,{...saved,trace:[]});await hit(p,'status','报告');
  assert.equal(await visible(p,'result'),false);assert.equal(await visible(p,'scope'),false);
  await p.keyboard.press('Escape');assert.equal(await visible(p,'dialog'),false);
  assert.equal(await p.evaluate(()=>document.activeElement?.id),'post-from-saved');
  assert.deepEqual(changes,[]);assert.deepEqual(reads,[]);
});
test('W06/W08/W09: actual current task, only one explicit read, no write, bad version refused, old response discarded',async t=>{
  const {p,changes,reads}=await workspace(t,true);
  await p.selectOption('#demo-sample','02');await p.click('#demo-run');await p.waitForSelector('#report-link:visible');
  await p.waitForSelector('#post-from-current:visible');
  assert.deepEqual(reads,[]);
  const changed=changes.length;
  await p.click('#post-from-current');await hit(p,'scope','p-6e73ee6e');
  const sheet='store_id,sku_id,date,units_sold\n'+Array.from({length:14},(_,i)=>
    's-2d4715,p-6e73ee6e,2025-06-'+(i+11)+',200').join('\n');
  await choose(p,sheet);await hit(p,'coverage','2025');await compare(p);
  await hit(p,'result','1,400');assert.equal(await p.getAttribute('#post-result','data-status'),'steady');
  await p.setViewportSize({width:320,height:790});assert.ok(await fits(p));
  await p.fill('#post-settled','2025-06-22');await compare(p);await hit(p,'result','2025-06-24');
  await p.click('#post-close');assert.equal(reads.length,1);
  await p.route('**/report',r=>r.fulfill({json:saved}));
  await p.click('#post-from-current');await hit(p,'status','报告');
  assert.equal(await visible(p,'scope'),false);await p.click('#post-close');
  await p.unroute('**/report');
  let resume!:()=>void;const pending=new Promise<void>(r=>resume=r);
  let arrived!:()=>void;const seen=new Promise<void>(r=>arrived=r);
  await p.route('**/report',async r=>{const res=await r.fetch();arrived();await pending;await r.fulfill({response:res}).catch(()=>{})});
  await p.click('#post-from-current');await seen;await p.keyboard.press('Escape');
  await p.click('#post-from-saved');await p.click('#post-demo');await hit(p,'scope','保温壶');resume();
  await compare(p);await hit(p,'result','2026-02-18');
  assert.equal(changes.length,changed);assert.ok(await fits(p));
});
test('W08/W09: a slower CSV cannot restore old values after a second choice or close',async t=>{
  const {p}=await workspace(t,true);
  await p.click('#post-from-saved');await openSaved(p);await hit(p,'scope','保温壶');
  await p.evaluate(()=>{
    const read=File.prototype.text;
    File.prototype.text=async function(){
      if(this.name==='slow.csv')await new Promise<void>(resolve=>{(window as any).releasePostRead=resolve});
      return read.call(this);
    };
  });
  await p.setInputFiles('#post-daily',file(csv,'slow.csv'));await p.waitForFunction(()=>!!(window as any).releasePostRead);
  await choose(p,csv.replace('108','30'));await hit(p,'coverage','其他');await compare(p);
  await p.evaluate(()=>(window as any).releasePostRead());await p.waitForTimeout(120);
  assert.equal(await p.getAttribute('#post-result','data-status'),'later');
  assert.match(await p.innerText('#post-result'),/306/);
  await p.click('#post-close');await p.click('#post-from-saved');
  assert.equal(await visible(p,'scope'),false);
});

test('W08/W10: paper must contain the same item, both week totals, exact two-week total and no source form',async t=>{
  const {p}=await workspace(t,true);
  await p.click('#post-from-saved');await p.click('#post-demo');await compare(p);
  await p.emulateMedia({media:'print'});await p.evaluate(()=>dispatchEvent(new Event('beforeprint')));
  const text=await p.innerText('body');
  for(const part of ['保温壶-02','384','397','781','55.79','276','02/18','2026-02-15','2026-02-28','不能证明','不会自动办结','不预测后续销量'])
    assert.ok(text.includes(part),part);
  assert.doesNotMatch(text,/用已存报告|合成复查日报|晨光杯|主导航|多商品巡检/);
  assert.equal(text.split('2026-02-15').length,2);
  await p.evaluate(()=>dispatchEvent(new Event('afterprint')));await p.emulateMedia({media:'screen'});
  assert.equal(await visible(p,'paper'),false);
});
test('W07/W09: never invent overlap, tabs have independent windows, blank example contains no private data',async t=>{
  const {p,ctx,changes}=await workspace(t);
  await openSaved(p);await hit(p,'scope','保温壶');
  const dl=p.waitForEvent('download');await p.click('#post-template');
  const header=await readFile(await(await dl).path(),'utf8');
  assert.equal(header.replace(/^\uFEFF/,'').trim(),'门店 ID,商品 SKU,日期,成交件数');
  const before=csv.split('\n').filter(x=>!x.includes('2026-02-14')).join('\n');
  await choose(p,before);await hit(p,'coverage','无重叠');await compare(p);
  await hit(p,'result','384');
  const other=await ctx.newPage();
  await other.goto(offline);await other.click('#post-demo');
  await other.fill('#post-start','2026-02-22');await compare(other);
  await hit(other,'result','419');
  assert.equal(await p.getAttribute('#post-result','data-status'),'fragile');
  assert.equal(await other.getAttribute('#post-result','data-status'),'steady');
  await p.close();await hit(other,'result','419');
  assert.deepEqual(changes,[]);
});
