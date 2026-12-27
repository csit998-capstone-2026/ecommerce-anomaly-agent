import test,{before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {chromium,type Page,type Browser} from 'playwright-core';
import {createDesk} from '../scripts/followup/server.ts';
import {localTokenizer} from '../src/experiments/replay.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
async function open(t:TestContext,width=1200,live=false){
  let url=pathToFileURL(resolve('offline/retry-review.html')).href;
  if(live){
    const folder=await mkdtemp(join(tmpdir(),'retry-reader-'));
    const service=createDesk(folder,{contextTokenCounter:await localTokenizer()});
    t.after(async()=>{await service.shutdown();await rm(folder,{recursive:true,force:true})});
    service.listen(0,'127.0.0.1');await once(service,'listening');
    const addr=service.address();assert.ok(addr&&typeof addr!=='string');
    url='http://127.0.0.1:'+addr.port+'/#experiments';
  }
  const ctx=await browser.newContext({offline:!live,reducedMotion:'reduce',viewport:{width,height:820}});
  ctx.setDefaultTimeout(4600);
  const p=await ctx.newPage(),errors:string[]=[];
  p.on('request',r=>{if(live?(!r.url().startsWith(new URL(url).origin+'/')||r.method()!=='GET'):r.url()!==url)errors.push(r.url())});
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',e=>{if(e.type()==='error')errors.push(e.text())});
  t.after(async()=>{await ctx.close();assert.deepEqual(errors,[])});
  await p.goto(url);
  if(live){
    await p.waitForSelector('#retry-review>summary');
    assert.equal(await p.locator('#retry-usage').count(),0);
    await p.locator('#retry-review>summary').press('Enter');
  }
  await p.waitForSelector('#retry-usage');
  return p;
}
const see=async(p:Page,id:string,word:string)=>assert.ok((await p.innerText('#retry-'+id)).includes(word),id+' expected '+word);
const pick=(p:Page,id:string,value:string)=>p.selectOption('#retry-'+id,value);
async function fits(p:Page){
  const over=await p.evaluate(()=>[...document.querySelectorAll('#retry-lab,#retry-lab *:not(option)')]
    .filter(e=>e instanceof HTMLElement&&e.clientWidth>0&&e.scrollWidth-e.clientWidth>2).map(e=>e.id||e.className));
  assert.deepEqual(over,[]);
}
for(const live of [false,true])test('B28–30,33 price cap, assignments, fallback and a clean reset '+(live?'in the desk':'offline'),async t=>{
  const p=await open(t,live?1250:320,live);
  await see(p,'usage','B 21 格');await see(p,'usage','C 43 格');
  await see(p,'choice','选 C');await see(p,'usage','99.50%');await see(p,'usage','98.49%');
  await fits(p);
  const slider=p.locator('#retry-slot');
  const start=await slider.boundingBox(),band=await p.locator('.rb-grid').boundingBox();
  assert.ok(start&&band&&Math.abs(start.x-band.x)<=8&&Math.abs(start.width-band.width)<=16);
  await slider.press('Home');await see(p,'choice','选 B');
  for(const key of ['PageUp','PageUp','PageUp','ArrowRight','ArrowRight'])await slider.press(key);
  assert.equal(await slider.inputValue(),'20');await see(p,'choice','选 B');
  await slider.press('ArrowRight');await see(p,'choice','选 C');assert.ok(await slider.evaluate(e=>e===document.activeElement));
  await pick(p,'remaining','3');await pick(p,'price','3');await see(p,'choice','选 B');await see(p,'usage','超过限价');
  await pick(p,'price','2');await pick(p,'group','missing');await see(p,'choice','选 B');await see(p,'usage','缺少分组');
  assert.doesNotMatch(await p.innerText('#retry-usage'),/99\.50|98\.49/);
  await pick(p,'remaining','0');await see(p,'choice','停止');await fits(p);
  await p.locator('#retry-reset').press('Enter');await see(p,'choice','选 C');
  assert.equal(await slider.inputValue(),'32');
  if(live){
    await p.locator('#retry-lab details>summary').press('Enter');await see(p,'lab','99.5%');
    await p.locator('#retry-review>summary').press('Enter');
    await p.locator('#retry-review>summary').press('Space');await p.waitForSelector('#retry-usage');
    assert.equal(await p.locator('#retry-usage').count(),1);
  }
});

test('B31–33 each batch and comparison shows real costs, failures and expected risks offline',async t=>{
  const p=await open(t,342);
  for(const batch of ['confirmation','legacy','development','confirmation']){
    const data=JSON.parse(await readFile('eval/results/retry-'+batch+'.json','utf8'));
    await pick(p,'batch',batch);
    assert.equal(await p.inputValue('#retry-state'),'common');
    assert.equal(await p.locator('#retry-state option').count(),Object.keys(data.cases).length);
    const net=(c:any)=>c.methods.balanced.good-c.methods.reference.good;
    await see(p,'loss','独立故障 '+(net(data.cases.independent)>0?'+':'')+net(data.cases.independent)+' 次');
    await see(p,'loss',(data.primary.balanced.actual*1000).toFixed(3));
    await see(p,'loss',(data.paired.single.interval[0]*1000).toFixed(3));
    for(const state of Object.keys(data.cases)){
      await pick(p,'state',state);
      const {n,methods}=data.cases[state];
      await see(p,'condition',n.toLocaleString('en-US'));
      for(const method of Object.keys(methods)){
        await pick(p,'method',method);
        const row=methods[method];
        assert.equal(await p.locator('#retry-condition').getAttribute('data-warn'),
          String(row.good<methods.reference.good||row.over>0||row.cost>methods.reference.cost));
        for(const k of ['good','reads','initialFailed','cost','over','withoutRetry','better','worse']){
          const out=await p.locator('#retry-results [data-key="'+k+'"]').innerText();
          assert.equal(out,row[k].toLocaleString('en-US'),[batch,state,method,k].join(' '));
        }
      }
      await fits(p);
    }
  }
  await pick(p,'method','previousBoth');await see(p,'condition','不受单次限价');
  await pick(p,'method','oracle');await see(p,'condition','真值');
  await p.emulateMedia({media:'print'});await p.setViewportSize({width:750,height:1010});await fits(p);
});
