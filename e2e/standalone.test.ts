import {test,before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium,type Browser,type Page} from 'playwright-core';
import {reopen} from '../scripts/standalone/report.js';

const url=pathToFileURL(resolve('offline/diagnose.html')).href;
let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
const data=async(n:string)=>readFile('data/mock-v1/files/examples/sample-'+n+'.json','utf8');
const file=(text:string,name='personal-file.json')=>({name,mimeType:name.endsWith('.csv')?'text/csv':'application/json',buffer:Buffer.from(text)});
const pick=(p:Page,id:string,text:string,name?:string)=>p.locator('#'+id).setInputFiles(file(text,name));
const waitFor=(p:Page,id:string)=>p.locator('#'+id).waitFor({state:'visible'});
const fit=async(p:Page)=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
const txt=(p:Page,s:string)=>p.locator(s).innerText();
async function get(p:Page,button:string){
  const d=p.waitForEvent('download');await p.locator('#'+button).press('Enter');
  const value=await d;assert.ok(!value.suggestedFilename().includes('personal-file'));
  return readFile(await value.path(),'utf8');
}
async function start(t:TestContext,width:number,mode=''){
  const p=await browser.newPage({viewport:{width,height:840},offline:true,reducedMotion:'reduce',timezoneId:'Asia/Shanghai'});
  const issues:string[]=[];
  p.setDefaultTimeout(6000);
  p.on('console',e=>{if(['error','log'].includes(e.type()))issues.push(e.text().slice(0,200))});
  p.on('pageerror',e=>issues.push(e.message.slice(0,120)));
  p.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('blob:'))issues.push(r.method()+' '+r.url().slice(0,100))});
  if(mode==='late')await p.addInitScript(()=>{
    const Real=window.Worker;
    (window as any).Worker=class extends Real {
      constructor(...args:any[]){
        super(args[0],args[1]);this.addEventListener('message',e=>{
          if(e.data?.data?.phase!=='diagnosed'||(window as any).blocked)return;
          e.stopImmediatePropagation();(window as any).blocked=true;
          (window as any).late=()=>this.dispatchEvent(new MessageEvent('message',{data:e.data}));
        });
      }
    };
  });
  if(mode==='unsupported')await p.addInitScript(()=>{(window as any).Worker=undefined});
  t.after(async()=>{await p.close();assert.deepEqual(issues,[])});
  await p.goto(url);assert.equal(p.url(),url);return p;
}

for(const width of [320,1280])test('L01/L05–L10: one file from example to evidence, question, print, download and clean recovery at '+width,async t=>{
  const p=await start(t,width);
  assert.equal(p.workers().length,0);
  assert.match(await txt(p,'#home'),/合成/);await fit(p);
  await p.locator('#example2').press('Enter');await waitFor(p,'report');
  assert.match(await txt(p,'#verdict'),/访客|流量/);assert.match(await txt(p,'#verdict'),/缺货/);
  assert.match(await txt(p,'#summary'),/−91\.4%|-91\.4%|下降 91\.4%/);
  assert.equal(await p.locator('#report').getAttribute('data-outcome'),'investigate');
  assert.equal(await p.locator('#report').getAttribute('data-phase'),'diagnosed');
  assert.equal(await p.locator('#trend svg').count(),1);
  assert.ok(await p.evaluate(()=>window.scrollY===0));
  await p.locator('#operations > summary').press('Enter');await fit(p);
  assert.match(await txt(p,'#operations'),/估算/);
  for(const m of ['销量','访客','库存'])assert.ok((await txt(p,'#operations')).includes(m));
  await p.fill('#question','访客流量下降的证据有哪些？');await p.press('#question','Enter');
  await p.locator('#answers [data-proof]').first().waitFor();
  const ref=await p.locator('#answers [data-proof]').first();await ref.press('Enter');
  await waitFor(p,'proof');
  assert.match(await txt(p,'#proof'),/访客/);assert.ok((await p.locator('#proof time[datetime]').count())>0);assert.ok(await p.locator('#proof tbody tr').count()>0);
  for(const {iso,spoken,heading} of await p.locator('#proof time').evaluateAll(nodes=>nodes.map(x=>({
    iso:(x as HTMLTimeElement).dateTime,spoken:x.getAttribute('aria-label'),heading:x.querySelector('span')?.textContent
  })))){
    assert.equal(spoken,iso);assert.match(heading!,/^\d{4}$/);
  }
  assert.equal(await p.locator('#origin').evaluate(e=>Array.from(e.childNodes).filter(n=>n.nodeType===Node.TEXT_NODE).length),0);
  await fit(p);await p.keyboard.press('Escape');assert.equal(await p.locator('#proof').isVisible(),false);
  await p.fill('#question','那反证呢？');await p.click('#send');
  await p.waitForFunction(()=>document.querySelectorAll('#answers [data-answer]').length===2);
  assert.match(await txt(p,'#answers'),/反证/);
  await p.click('#end-topic');await fit(p);
  await p.emulateMedia({media:'print'});await fit(p);
  const printed=await txt(p,'body');
  for(const key of ['合成','2025-05-28','2025-06-10','诊断','库存'])assert.ok(printed.includes(key),key);
  assert.doesNotMatch(printed,/那反证呢|personal-file|选择日报|同一项诊断|导出原件/);
  await p.emulateMedia({media:'screen'});
  const raw=await get(p,'download-report'),original=await get(p,'download-input');
  const r=reopen(raw);assert.equal(r.localEdition,'single-file-v1');
  assert.deepEqual(JSON.parse(original),JSON.parse(await data('02')));
  await p.click('#clear');await waitFor(p,'home');
  assert.equal(await p.locator('#answers [data-answer]').count(),0);
  assert.ok(!await p.evaluate(v=>document.body.textContent!.includes(v),r.runId));
  await p.reload();
  await pick(p,'saved-file',raw);await waitFor(p,'report');await fit(p);
  assert.equal(await p.getAttribute('#report','data-phase'),'archive');
  assert.equal(await p.isVisible('#download-input'),false);
  assert.match(await txt(p,'#origin'),/未经认证|无法认证/);
  await pick(p,'match-file',original);
  await p.waitForFunction(()=>document.querySelector('#binding')?.getAttribute('data-match')==='yes');
  await pick(p,'match-file',await data('04'));
  await p.waitForFunction(()=>document.querySelector('#binding')?.getAttribute('data-match')==='no');
  assert.match(await txt(p,'#binding'),/不符|未匹配/);
  await p.fill('#question','为什么销量下跌？');await p.click('#send');await p.waitForSelector('#answers [data-answer]');
  assert.match(await txt(p,'#answers'),/流量/);await fit(p);assert.equal(p.url(),url);
});
test('L02/L03/L04/L06: confirm scope on a mixed CSV, revoke preview after edits, and dispatch the selected product once',async t=>{
  const p=await start(t,352);
  const csv=await readFile('examples/store-round.csv','utf8');
  await pick(p,'input-file',csv,'multi.csv');await waitFor(p,'sheet');await fit(p);
  assert.equal(await p.isVisible('#confirm'),false);
  await p.selectOption('#product','1');await waitFor(p,'sheet-fields');
  assert.match(await txt(p,'#product option[value="1"]'),/^保温壶-02/);
  assert.equal(await p.inputValue('#sku'),'保温壶-02');
  assert.equal(await p.inputValue('#before-start'),'2026-02-01');assert.equal(await p.inputValue('#after-end'),'2026-02-14');
  assert.equal(await p.inputValue('#updated'),'');assert.equal(await p.inputValue('#fetched'),'');
  await p.fill('#source','合成日报');await p.selectOption('#nature','synthetic');
  await p.fill('#updated','2026-02-15T10:00');await p.fill('#fetched','2026-02-15T11:00');
  await p.click('#preview-csv');await waitFor(p,'confirm');
  assert.match(await txt(p,'#confirm'),/保温壶-02/);
  assert.doesNotMatch(await txt(p,'#confirm'),/晨光杯/);
  assert.match(await txt(p,'#confirm'),/02-15T02:00|02-15 10:00/);
  await fit(p);
  await p.fill('#source','合成日报二');assert.equal(await p.isVisible('#confirm'),false);
  await p.click('#preview-csv');await waitFor(p,'confirm');
  await p.evaluate(()=>{const b=document.querySelector<HTMLButtonElement>('#run')!;b.click();b.click()});
  await waitFor(p,'report');await fit(p);
  assert.match(await txt(p,'#report'),/保温壶-02/);assert.doesNotMatch(await txt(p,'#report'),/晨光杯/);
  const saved=JSON.parse(await get(p,'download-report'));
  assert.equal(saved.provenance,'合成日报二');
  assert.equal(saved.salesSummary.baselineDailyAverage,60);assert.equal(saved.salesSummary.anomalyDailyAverage,46);
  assert.equal(await p.locator('#report [data-run]').count(),1);
  await p.click('#clear');await waitFor(p,'home');
  await pick(p,'input-file',await data('04'));await waitFor(p,'confirm');
  assert.equal(await p.isVisible('#report'),false);
  await p.locator('#run').press('Enter');await waitFor(p,'report');
  assert.equal(await p.getAttribute('#report','data-outcome'),'uncertain');
  assert.match(await txt(p,'#verdict'),/不足|暂不/);
  await p.locator('#metrics > summary').press('Enter');
  assert.match(await txt(p,'#metric-content'),/缺报|无法比较|不可用|不足/);
  assert.ok((await p.locator('#metric-content time[datetime]').count())>0);
  assert.equal(await p.isVisible('#match-file'),false);
});
test('L15: cancelling a nearly complete run and switching SKU prevents a late report from replacing the new one',async t=>{
  const p=await start(t,1200,'late');
  await p.click('#example2');
  await p.waitForFunction(()=>!!(window as any).blocked);
  await p.click('#cancel');await waitFor(p,'home');
  await p.click('#example4');await waitFor(p,'report');
  await p.evaluate(()=>(window as any).late());await p.waitForTimeout(100);
  assert.equal(await p.getAttribute('#report','data-outcome'),'uncertain');
  assert.doesNotMatch(await txt(p,'#report'),/p-6e73ee6e/);
  assert.match(await txt(p,'#report'),/p-edd4fbfa/);
  assert.equal((await p.locator('#answers [data-answer]').count()),0);
});
test('L11/L20: a mistaken report, incorrect scope, invalid bytes, oversized file and broken references leave no partial result',async t=>{
  const p=await start(t,960);
  const r=JSON.parse(await readFile('examples/saved-round.json','utf8')).data.rows[0].report;
  const saved=JSON.stringify(r);
  r.evidence[0].explanation='<img src=x onerror=alert(1)>';
  const wrongs=[['saved-file',file(JSON.stringify(r))],['input-file',file(saved)],['saved-file',file(await data('02'))],
    ['input-file',file(' '.repeat(1048577))],['input-file',{...file(''),buffer:Buffer.from([255,255,250])}],
    ['input-file',file('{"same":1,"same":2}')]] as const;
  for(const [id,obj] of wrongs){
    await p.locator('#'+id).setInputFiles(obj);await waitFor(p,'error');
    assert.equal(await p.isVisible('#report'),false);
    assert.equal(await p.isVisible('#confirm'),false);
    assert.ok(!(await txt(p,'#error')).includes('personal-file'));await fit(p);
  }
  await pick(p,'saved-file',saved);await waitFor(p,'report');
  await p.locator('#operations > summary').press('Enter');
  assert.match(await txt(p,'#operations'),/未重新分词|未复算词表/);assert.equal(await p.isVisible('#error'),false);
});
test('L10: unsupported environments direct the user to a working alternative before choosing a file',async t=>{
  const p=await start(t,375,'unsupported');
  await waitFor(p,'unsupported');assert.match(await txt(p,'#unsupported'),/浏览器/);
  assert.ok(await p.locator('#example2').isDisabled());assert.equal(p.workers().length,0);
});

test('D09 user downloads all four original inputs byte for byte after running the offline examples',async t=>{
  const p=await start(t,960);
  const {inspectInput}=await import('../scripts/standalone/engine.js');
  const {checkedLesson}=await import('../scripts/local-update/lesson.ts');
  const {input}=await checkedLesson();
  for(const [button,raw] of [
    ['example2',await data('02')],['example4',await data('04')],
    ['example-gap',await readFile('data/rehearsal/gap.json','utf8')],['example-stock',JSON.stringify(input)]
  ] as const){
    const packet=await inspectInput(raw);
    await p.locator('#'+button).press('Enter');await waitFor(p,'report');
    const downloaded=await get(p,'download-input');
    assert.equal(downloaded,JSON.stringify(packet.input));
    const report=JSON.parse(await get(p,'download-report'));
    assert.equal(report.inputVersion,packet.inputVersion);
    await p.click('#clear');await waitFor(p,'home');
  }
});
