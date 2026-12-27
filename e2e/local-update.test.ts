import assert from 'node:assert/strict';
import {before,after,test,type TestContext} from 'node:test';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium,type Page,type Browser} from 'playwright-core';
import {versionOf} from '../src/runtime/requests.ts';
import {buildSupplementPlan,applySupplement} from '../src/runtime/supplements.ts';
import {matchOriginal,reopen} from '../scripts/standalone/report.js';
let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
const path=pathToFileURL(resolve('offline/diagnose.html')).href;
const wait=async(p:Page,s:string)=>p.locator(s).waitFor({state:'visible'});
async function setup(t:TestContext,width:number,hold=false){
  const p=await browser.newPage({offline:true,reducedMotion:'reduce',locale:'zh-CN',timezoneId:'Asia/Shanghai',viewport:{width,height:770}});
  p.setDefaultTimeout(5000);
  const issues:string[]=[];
  p.on('request',r=>{if(!r.url().startsWith('blob:')&&r.url()!==path)issues.push(r.method())});
  p.on('pageerror',e=>issues.push(e.message.slice(0,120)));
  p.on('console',e=>{if(['error','log'].includes(e.type()))issues.push(e.text().slice(0,120))});
  t.after(async()=>{await p.close();assert.deepEqual(issues,[])});
  if(hold)await p.addInitScript(()=>{
    const Real=window.Worker;
    (window as any).Worker=class extends Real{
      constructor(...v:any[]){
        super(v[0],v[1]);
        this.addEventListener('message',e=>{
          if(!e.data.data?.delta||(window as any).delayed)return;
          e.stopImmediatePropagation();
          (window as any).delayed=()=>this.dispatchEvent(new MessageEvent('message',{data:e.data}));
        });
      }
    };
  });
  await p.goto(path);
  assert.ok(await p.isVisible('#example-gap'));
  return p;
}
const fit=async(p:Page)=>assert.ok(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open]')].every(x=>x.scrollWidth<=x.clientWidth+1)));
const get=async(p:Page,id:string)=>{
  const next=p.waitForEvent('download');
  await p.locator('#'+id).press('Enter');
  const downloaded=await next;
  return readFile(await downloaded.path(),'utf8');
};
const pick=(p:Page,id:string,text:string)=>p.locator('#'+id+'-file').setInputFiles({name:'input.json',mimeType:'application/json',buffer:Buffer.from(text)});
const parent=async(p:Page)=>{
  await p.locator('#example-gap').press('Enter');await wait(p,'#report');
  assert.equal(await p.getAttribute('#report','data-outcome'),'uncertain');
};
async function plan(p:Page){
  await p.locator('#start-update').press('Enter');await wait(p,'#update-form');
  assert.match(await p.innerText('#update-slots'),/2024-11-04/);await fit(p);
}
async function price(p:Page){
  await plan(p);await p.locator('#fill-update').press('Enter');
  const first=p.locator('[data-slot]').first();assert.equal(await first.inputValue(),'415');
  await p.locator('#preview-update').press('Enter');await wait(p,'#confirm-update');await fit(p);
}
for(const width of [320,1250])test('L29–37: price correction, stale preview, double commit, original and child replay, '+width,async t=>{
  const p=await setup(t,width);
  await parent(p);
  const before=await get(p,'download-report'),oldInput=await get(p,'download-input');
  const report=reopen(before);
  await p.fill('#question','价格是原因吗？');await p.press('#question','Enter');await wait(p,'[data-answer]');
  await price(p);
  assert.match(await p.innerText('#update-details'),/415/);
  await p.locator('[data-slot]').first().fill('416');
  assert.equal(await p.isVisible('#confirm-update'),false);
  await p.locator('[data-slot]').first().fill('-1');
  await p.click('#preview-update');await wait(p,'#update-error');
  assert.equal(await p.isVisible('#confirm-update'),false);
  await p.locator('#fill-update').press('Enter');await p.click('#preview-update');await wait(p,'#confirm-update');
  await p.locator('#confirm-update').evaluate((el:HTMLButtonElement)=>{el.click();el.click()});
  await wait(p,'#delta');
  await fit(p);
  assert.ok(!(await p.isVisible('#update')));
  assert.match(await p.innerText('#delta'),/11-04/);
  assert.match(await p.innerText('#delta'),/暂|不足/);
  assert.equal(await p.locator('[data-answer]').count(),0);
  assert.equal(await p.getAttribute('#report','data-outcome'),'investigate');
  const current=await get(p,'download-report'),newOriginal=await get(p,'download-input');
  const r=reopen(current),check=buildSupplementPlan(report,report.inputVersion),expected=applySupplement(JSON.parse(oldInput),check,check.demo);
  assert.equal(r.inputVersion,versionOf(expected));
  assert.deepEqual(JSON.parse(newOriginal),expected);
  assert.equal(r.revision.parentRunId,report.runId);
  assert.equal(r.revision.sequence,1);
  assert.equal(await get(p,'previous-report'),before);
  assert.equal(await get(p,'previous-input'),oldInput);
  assert.ok(await matchOriginal(r,newOriginal));
  await p.click('#start-update');await wait(p,'#update-note');await p.locator('#update-note').getByText(/没有|无需/).first().waitFor();
  await p.keyboard.press('Escape');
  await p.fill('#question','支付转化的证据呢？');await p.press('#question','Enter');await wait(p,'[data-answer]');
  await p.emulateMedia({media:'print'});await fit(p);
  // The complete synthetic receipt, including its limitations and run ID, fits one physical sheet.
  const proof=await p.pdf({format:'A4',preferCSSPageSize:true,printBackground:true});
  assert.equal(proof.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length,1);
  assert.doesNotMatch(await p.innerText('body'),/录入来源|填入示例|支付转化的证据呢|补查来源|上版原件/);
  await p.emulateMedia({media:'screen'});
  await p.click('#clear');
  assert.equal(await p.locator('[data-slot]').count(),0);
  assert.ok(!await p.evaluate(code=>document.body.textContent!.includes(code),r.inputVersion.slice(0,12)));
  await pick(p,'saved',current);await wait(p,'#report');
  assert.equal(await p.isVisible('#delta'),false);assert.equal(await p.isVisible('#start-update'),false);
  assert.match(await p.innerText('#edition'),/补查/);
  await p.click('#clear');await pick(p,'saved',before);await wait(p,'#report');
  await pick(p,'match',oldInput);await wait(p,'[data-match=yes]');
  await plan(p);await p.keyboard.press('Escape');await pick(p,'match',newOriginal);await wait(p,'[data-match=no]');
  assert.equal(await p.isVisible('#start-update'),false);
});
test('L34: an offline child completing after cancellation never replaces the existing parent',async t=>{
  const p=await setup(t,980,true);
  await parent(p);const before=await get(p,'download-report');
  await price(p);await p.click('#confirm-update');
  await p.waitForFunction(()=>!!(window as any).delayed);
  await p.click('#cancel-update');await p.evaluate(()=>(window as any).delayed());
  assert.equal(await get(p,'download-report'),before);
  assert.equal(await p.isVisible('#delta'),false);
  await price(p);await p.click('#confirm-update');await wait(p,'#delta');
});
test('L30–36: two actual missing days, one at a time, no visible teaching value outside the exact example',async t=>{
  const p=await setup(t,375);
  const raw=await readFile('examples/two-price-gaps.json','utf8');
  await pick(p,'input',raw);await wait(p,'#run');await p.click('#run');await wait(p,'#report');
  let previous=JSON.parse(await get(p,'download-report'));
  for(const [i,value] of ['412','420'].entries()){
    await p.click('#start-update');await wait(p,'#update-form');
    assert.equal(await p.isVisible('#fill-update'),false);
    assert.equal(await p.locator('[data-slot]').count(),2-i);
    await p.locator('[data-slot]').first().fill(value);
    await p.fill('#update-source','合成练习');
    await p.fill('#update-time','2024-11-27T10:00');
    await p.fill('#update-fetched','2024-11-27T11:00');
    await p.click('#preview-update');await wait(p,'#confirm-update');await fit(p);
    await p.click('#confirm-update');await p.waitForFunction(id=>document.querySelector('[data-run]')?.getAttribute('data-run')!==id&&!!document.querySelector('#delta:not([hidden])'),previous.runId);
    const current=reopen(await get(p,'download-report'));
    assert.equal(current.revision.sequence,i+1);
    assert.equal(current.revision.parentRunId,previous.runId);
    assert.equal(current.revision.changes[0].observedDate,'2024-11-0'+(i+4));
    previous=current;
  }
});
