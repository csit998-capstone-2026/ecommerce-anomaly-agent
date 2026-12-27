import test,{before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium,type Browser,type Page} from 'playwright-core';
import {practiceRound} from '../scripts/rounds/practice.js';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
async function reader(t:TestContext,width=1200){
  const ctx=await browser.newContext({offline:true,acceptDownloads:true,reducedMotion:'reduce',viewport:{width,height:850}});
  ctx.setDefaultTimeout(5400);
  const p=await ctx.newPage();
  const uri=pathToFileURL(resolve('offline/round-review.html')).href;
  const issues:string[]=[];
  p.on('request',r=>{if(r.url()!==uri&&!r.url().startsWith('blob:'))issues.push(r.url())});
  p.on('pageerror',e=>issues.push(e.message));
  p.on('console',e=>{if(e.type()==='error')issues.push(e.text())});
  t.after(async()=>{await ctx.close();assert.deepEqual(issues,[])});
  await p.goto(uri);
  await p.waitForSelector('#saved-pick');
  return p;
}
const file=(text:string,name='archive.json')=>({name,mimeType:name.endsWith('.csv')?'text/csv':'application/json',buffer:Buffer.from(text)});
const see=(p:Page,s:string,text:string)=>p.locator(s).filter({hasText:text}).waitFor();
async function fits(p:Page){
  const wide=await p.evaluate(()=>['body','#saved-body','.sv-card','.sv-start','.sv-compare'].filter(s=>
    Array.from(document.querySelectorAll(s)).some(e=>e.clientWidth+1<e.scrollWidth)));
  assert.deepEqual(wide,[]);
}
async function basics(p:Page){
  await p.locator('#saved-sample').press('Enter');
  await see(p,'#saved-body','晨光杯-01');await see(p,'#saved-body','372');
  assert.equal(await p.locator('.sv-card').count(),5);
}
test('S47 S48 S55: a five-item real download opens over file:// with no server or network, including the price that was read',async t=>{
  const p=await reader(t);await basics(p);
  const stored=JSON.parse(await readFile('examples/saved-round.json','utf8'));
  await fits(p);
  const tea=p.locator('.sv-card').filter({hasText:'茶壶-05'});
  await tea.locator('details').last().locator('summary').press('Enter');
  await see(p,'.sv-card details[open]','已按记录复算输入版本');
  await p.setInputFiles('#saved-csv','examples/store-round.csv');
  await see(p,'#saved-compare-status','5 款相符');
  const original=practiceRound().text;
  const text=original.replace(/茶壶-05,2026-02-06,[^\n]+/,s=>s.replace(',188,0',',189,0'))
    .replace(/晨光杯-01,2026-02-06,[^\n]+/,s=>s.replace(',39,0',',40,0'));
  assert.notEqual(text,original);
  await p.setInputFiles('#saved-csv',file(text,'changed.csv'));
  await see(p,'#saved-compare-status','3 款相符，2 款不同');
  assert.deepEqual(await p.locator('.sv-card .sv-check').allTextContents(),['与原表不同，请检查版本','原表相符','原表相符','与原表不同，请检查版本','原表相符']);
  await p.setInputFiles('#saved-csv',{...file('','bad.csv'),buffer:Buffer.from([0xff])});
  await see(p,'#saved-compare-status','未能读取');
  assert.equal(await p.locator('.sv-check:visible').count(),0);
  for(const [i,node] of (await p.locator('.sv-card [download]').all()).entries()){
    const [d]=await Promise.all([p.waitForEvent('download'),node.press('Enter')]);
    assert.equal(await readFile(await d.path(),'utf8'),JSON.stringify(stored.data.rows[i].report));
  }
  await p.setViewportSize({width:320,height:666});
  await p.locator('.sv-card summary').first().press('Enter');
  await see(p,'.sv-days li[data-changed=true]','2026-02-13');
  await fits(p);
  await p.reload();
  await p.waitForSelector('#saved-pick');assert.equal(await p.locator('.sv-card').count(),0);
});

test('S46 S53 S63: an invalid archive clears the old result, stale reads never flash or persist and labels remain inert',async t=>{
  const p=await reader(t,320);
  const saved=await readFile('examples/saved-round.json','utf8');
  await p.evaluate(()=>{
    const read=File.prototype.arrayBuffer;
    File.prototype.arrayBuffer=function(){
      if(this.name.startsWith('delayed.'))return new Promise<ArrayBuffer>(resolve=>{
        (window as any).late=()=>read.call(this).then(resolve);
      });
      return read.call(this);
    };
  });
  await basics(p);
  const old=await p.locator('.sv-card [download]').first().getAttribute('href');
  await p.setInputFiles('#saved-json',file(saved,'delayed.json'));await p.waitForFunction(()=>!!(window as any).late);
  assert.equal(await p.locator('.sv-card').count(),0);
  await p.setInputFiles('#saved-json',file(saved.slice(1)));
  await see(p,'#saved-status','没有打开任何报告');
  await p.evaluate(async()=>{await (window as any).late();delete (window as any).late});
  await p.waitForTimeout(60);assert.equal(await p.locator('.sv-card').count(),0);
  await basics(p);
  assert.notEqual(await p.locator('.sv-card [download]').first().getAttribute('href'),old);
  await p.setInputFiles('#saved-csv',file(practiceRound().text,'delayed.csv'));await p.waitForFunction(()=>!!(window as any).late);
  await p.setInputFiles('#saved-csv',file('unreadable','current.csv'));
  await see(p,'#saved-compare-status','5 款无法核对');
  await p.evaluate(async()=>{await (window as any).late();delete (window as any).late});
  await p.waitForTimeout(60);
  await see(p,'#saved-compare-status','5 款无法核对');
  const replacement=JSON.parse(saved);
  replacement.data.rows[0].report.recommendation='<img src=x onerror=alert(1)>请先检查访客';
  replacement.sha256=hash('sha256',JSON.stringify(replacement.data));
  await p.setInputFiles('#saved-json',file(JSON.stringify(replacement)+'\n'));await see(p,'#saved-body','<img src=x');
  assert.equal(await p.locator('#saved-body img').count(),0);
  assert.equal(await p.locator('.sv-check:visible').count(),0);
  await fits(p);
  await p.setInputFiles('#saved-json',file(saved,'delayed.json'));
  await p.waitForFunction(()=>!!(window as any).late);
  await p.locator('#saved-clear').press('Enter');
  await p.evaluate(()=>(window as any).late());
  await p.waitForTimeout(60);assert.equal(await p.locator('#saved-body').textContent(),'');
  assert.equal(await p.locator('#saved-status').textContent(),'');
});

test('S68–71: navigate discrepancies in one tap and distinguish verified changed cells from withheld values at 320px',async t=>{
  const p=await reader(t,320);await basics(p);
  const text=practiceRound().text
    .replace(/茶壶-05,2026-02-06,[^\n]+/,s=>s.replace(',188,0',',189,0'))
    .replace(/晨光杯-01,2026-02-06,[^\n]+/,s=>s.replace(',39,0',',49999,0'))
    .replaceAll('随行杯-04','周边-44');
  await p.setInputFiles('#saved-csv',file(text,'adjusted.csv'));
  await see(p,'#saved-compare-status','2 款相符，2 款不同，1 款无法核对');
  const jump=p.locator('#saved-issues button');
  assert.equal(await jump.count(),3);
  await jump.nth(2).press('Enter');
  const tea=p.locator('.sv-card').nth(3);
  assert.ok(await tea.evaluate(node=>node.querySelector('h4')===document.activeElement));
  await see(p,'.sv-diff','2026-02-06');
  assert.match(await tea.innerText(),/价格.*188.*189/);
  assert.match(await tea.innerText(),/当次建议/);
  await tea.locator('.sv-back').press('Enter');
  assert.ok(await jump.nth(2).evaluate(node=>node===document.activeElement));
  await jump.first().press('Enter');
  await see(p,'.sv-diff','已查数值相同');
  assert.doesNotMatch(await p.innerText('#saved-body'),/49999/);
  await fits(p);
  await p.setInputFiles('#saved-csv',file(practiceRound().text,'again.csv'));
  await see(p,'#saved-compare-status','5 款相符');
  assert.equal(await p.locator('.sv-diff:visible').count(),0);
  assert.equal(await jump.count(),0);
  assert.doesNotMatch(await p.innerText('#saved-body'),/当次建议|189|49999/);
});
