import {before,after,test,type TestContext} from 'node:test';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {chromium,type Page,type Browser} from 'playwright-core';
import {versionOf} from '../src/runtime/requests.ts';
import {lesson} from '../scripts/local-update/lesson.ts';
import {applySupplement,buildSupplementPlan} from '../src/runtime/supplements.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
const url=pathToFileURL(resolve('offline/diagnose.html')).href;
const {input,origin,csv}=lesson();
async function setup(t:TestContext,width:number,hold=false){
  const p=await browser.newPage({offline:true,reducedMotion:'reduce',locale:'zh-CN',
    timezoneId:'Asia/Shanghai',viewport:{width,height:800}});
  p.setDefaultTimeout(6500);
  const issues:string[]=[];
  p.on('request',r=>{if(!r.url().startsWith('blob:')&&r.url()!==url)issues.push('network')});
  p.on('pageerror',e=>issues.push(e.message));p.on('console',e=>{if(['log','error'].includes(e.type()))issues.push(e.text().slice(0,60))});
  t.after(async()=>{await p.close();assert.deepEqual(issues,[])});
  if(hold)await p.addInitScript(()=>{
    const Original=window.Worker;
    (window as any).Worker=class extends Original{
      constructor(...args:any[]){
        super(args[0],args[1]);
        this.addEventListener('message',e=>{
          if(!e.data.data?.result?.selected||(window as any).late)return;
          e.stopImmediatePropagation();
          (window as any).late=()=>this.dispatchEvent(new MessageEvent('message',{data:e.data}));
        });
      }
    };
  });
  await p.goto(url);
  assert.ok(await p.isVisible('#example-stock'));
  return p;
}
const fit=(p:Page)=>p.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open]')].every(x=>x.scrollWidth<=x.clientWidth+1));
const values=(p:Page)=>p.locator('[data-slot]').evaluateAll(fields=>fields.map(x=>(x as HTMLInputElement).value));
const status=(p:Page,re:RegExp)=>p.locator('#daily-status').filter({hasText:re}).waitFor({state:'visible'});
const pick=(p:Page,raw:string)=>p.setInputFiles('#daily-file',{name:'核实表.csv',mimeType:'text/csv',buffer:Buffer.from(raw)});
const key=async(p:Page,id:string)=>{await p.waitForSelector('#'+id);await p.press('#'+id,'Enter')};
const get=async(p:Page,id:string)=>{
  const f=p.waitForEvent('download');await key(p,id);return readFile(await (await f).path(),'utf8');
};
async function begin(p:Page){
  for(const id of ['example-stock','start-update'])await key(p,id);
  await p.waitForSelector('#daily-demo');
  assert.deepEqual(await values(p),Array(6).fill(''));assert.equal(await p.isVisible('#fill-update'),false);
}
for(const width of [320,1200])test('L69–75: select, accept once, confirm, pair and reopen an actual zero in all six days at '+width,async t=>{
  const p=await setup(t,width);await begin(p);
  assert.equal((await get(p,'daily-export')).replace(/^\uFEFF/,''),csv);
  await key(p,'daily-demo');await p.waitForSelector('#daily-transfer');
  assert.match(await p.innerText('#daily-summary'),/6 项/);
  assert.match(await p.innerText('#daily-summary'),/22/);
  assert.equal(await p.locator('#daily-table tbody tr').count(),6);
  const table=p.locator('#daily-table');
  assert.equal(await table.getAttribute('tabindex'),'0');
  if(width>1000)assert.ok(await table.evaluate(el=>el.scrollHeight<=el.clientHeight+1));
  await table.focus();await table.press('End');
  assert.match(await p.innerText('#daily-table'),/18[\s\S]*10-13/);
  assert.deepEqual(await values(p),Array(6).fill(''));assert.equal(await p.inputValue('#update-source'),'');
  assert.equal(await p.isDisabled('#preview-update'),true);assert.ok(await fit(p));
  await p.locator('#daily-transfer').evaluate((x:HTMLButtonElement)=>{x.click();x.click()});
  assert.deepEqual(await values(p),Array(6).fill('0'));
  assert.equal(await p.inputValue('#update-source'),origin.source);
  assert.ok(!await p.isVisible('#confirm-update'));assert.ok(await fit(p));
  for(const id of ['preview-update','confirm-update'])await key(p,id);
  await p.waitForSelector('#delta');
  assert.match(await p.innerText('#verdict'),/优先核对缺货/);
  assert.match(await p.innerText('#summary'),/46\.8/);
  const data=JSON.parse(await get(p,'save-pair'));
  const r=data.previous.report,plan=buildSupplementPlan(r,r.inputVersion);
  const expected=applySupplement(input,plan,{...origin,entries:plan.slots.map(({metric,observedDate})=>({metric,observedDate,value:0}))});
  assert.deepEqual(data.current.input,expected);assert.equal(data.current.report.inputVersion,versionOf(expected));
  assert.deepEqual(data.previous.input,input);assert.equal(data.current.report.revision.changes.length,6);
  await p.click('#clear');await p.setInputFiles('#pair-file',{name:'pair.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  await p.waitForSelector('#delta');assert.equal(await p.getAttribute('#report','data-phase'),'paired');
  assert.match(await p.innerText('#delta'),/6 项/);assert.ok(await fit(p));
});
test('L72–74: draft preservation, conflicting current sheet and deliberate acceptance after edits',async t=>{
  const p=await setup(t,363);await begin(p);const field=p.locator('[data-slot]');
  await field.first().fill('8');await pick(p,csv);
  await status(p,/冲突/);assert.match(await p.innerText('#daily-summary'),/18[\s\S]*10-13/);
  assert.equal(await p.isVisible('#daily-transfer'),false);assert.equal(await field.first().inputValue(),'8');
  await field.first().fill('0');await pick(p,csv);
  await p.waitForSelector('#daily-transfer');assert.match(await p.innerText('#daily-summary'),/5 项/);
  await field.nth(1).fill('2');assert.equal(await p.isVisible('#daily-transfer'),false);
  await field.nth(1).fill('');await pick(p,csv);
  await p.click('#daily-transfer');assert.deepEqual(await values(p),Array(6).fill('0'));
  assert.equal(await p.inputValue('#update-source'),'');
  await field.nth(2).fill('9');await p.click('#daily-undo');
  assert.deepEqual(await values(p),['0','','9','','','']);
  await pick(p,csv.replace('10-19,482','10-19,123456789'));
  await status(p,/冲突/);assert.doesNotMatch(await p.innerText('#update'),/123456789/);assert.ok(await fit(p));
  await p.click('#cancel-update');await p.waitForSelector('#update',{state:'hidden'});
  await p.click('#start-update');await p.click('#daily-demo');await p.click('#daily-transfer');
  await p.click('#preview-update');await p.waitForSelector('#confirm-update');
  await pick(p,'date,price\n2024-11-03,415');
  await status(p,/门店/);assert.ok(!await p.isVisible('#confirm-update'));
  await p.click('#daily-undo');assert.deepEqual(await values(p),Array(6).fill(''));
  assert.equal(await p.inputValue('#update-source'),'');
});
test('L74: abandon held reconciliation, open a different product, late result cannot replace its draft',async t=>{
  const p=await setup(t,1200,true);await begin(p);
  await p.click('#daily-demo');await p.waitForFunction(()=>!!(window as any).late);
  await p.keyboard.press('Escape');await p.click('#clear');await p.click('#example-gap');await p.click('#start-update');
  await p.waitForSelector('#fill-update');assert.equal(await p.isVisible('#daily-demo'),false);
  await p.evaluate(()=>(window as any).late());
  await p.click('#fill-update');await p.click('#preview-update');await p.waitForSelector('#confirm-update');
  assert.deepEqual(await values(p),['415']);assert.equal(await p.isVisible('#daily-transfer'),false);
  assert.ok(!await p.innerText('#daily-status'));assert.ok(await fit(p));
});

test('L76: never fold two adopted sheets or a manually typed source into the synthetic lesson batch',async t=>{
  const p=await setup(t,680);await begin(p);
  await p.fill('#update-source','手录账单');
  await p.click('#daily-demo');
  await status(p,/来源|时间/);
  assert.equal(await p.isVisible('#daily-transfer'),false);
  assert.equal(await p.inputValue('#update-source'),'手录账单');
  const second=csv.split('\n').filter((x,i)=>x&&(i===0||i!==17)).join('\n');
  await pick(p,second);await p.click('#daily-transfer');
  assert.deepEqual(await values(p),['','0','0','0','0','0']);
  await pick(p,csv);await status(p,/撤销|上一张/);
  assert.equal(await p.isVisible('#daily-transfer'),false);assert.ok(!await p.inputValue('[data-slot="0"]'));
  await p.click('#daily-undo');await pick(p,csv);await p.click('#daily-transfer');
  assert.deepEqual(await values(p),Array(6).fill('0'));
  assert.equal(await p.inputValue('#update-source'),'手录账单');
});
