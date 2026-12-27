import {before,after,test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {chromium,type Browser,type Page} from 'playwright-core';
let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
const url=pathToFileURL(resolve('offline/diagnose.html')).href;
const press=async(p:Page,id:string)=>{await p.waitForSelector('#'+id);await p.press('#'+id,'Enter')};
const select=(p:Page,i:number,value:string)=>p.locator('#stock-flag-'+i+'-'+(value||'unknown')+' + span').click();
const start=async(p:Page)=>{
  await press(p,'example-stock');await press(p,'start-update');
  await p.waitForSelector('#daily-demo');await press(p,'stock-toggle');
};
const probe=async(p:Page)=>{
  await press(p,'stock-run');await p.waitForSelector('#stock-output');
};
const slots=(p:Page)=>p.locator('[data-slot]').evaluateAll(nodes=>nodes.map(n=>(n as HTMLInputElement).value));
const fit=async(p:Page)=>assert.ok(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open]')]
  .every(n=>n.scrollWidth<=n.clientWidth+1)));
const save=async(p:Page,id:string)=>{
  const ready=p.waitForEvent('download');await press(p,id);return readFile(await (await ready).path());
};
const open=(p:Page,id:string,buffer:Buffer)=>p.setInputFiles('#'+id,{name:'report.json',mimeType:'application/json',buffer});
async function setup(t:TestContext,width=1200,delay=false){
  const p=await browser.newPage({offline:true,reducedMotion:'reduce',viewport:{width,height:828},locale:'zh-CN'});
  p.setDefaultTimeout(7000);
  const problems:string[]=[];
  p.on('pageerror',e=>problems.push(e.message));
  p.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('blob:'))problems.push('unexpected request')});
  p.on('console',e=>{if(e.type()==='error')problems.push(e.text().slice(0,60))});
  t.after(async()=>{await p.close();assert.deepEqual(problems,[])});
  if(delay)await p.addInitScript(()=>{
    const Original=window.Worker;
    const state=window as any;
    state.reviews=0;
    state.Worker=class extends Original{
      constructor(url:URL|string,opt?:WorkerOptions){
        super(url,opt);
        this.addEventListener('message',e=>{
          if(!Array.isArray(e.data.data?.actions))return;
          state.reviews++;
          if(state.reviews===1){
            e.stopImmediatePropagation();
            state.slow=()=>this.dispatchEvent(new MessageEvent('message',{data:e.data}));
          }else if(state.interrupt){
            e.stopImmediatePropagation();state.interrupt=false;
            this.dispatchEvent(new Event('error'));
          }
        });
      }
    };
  });
  await p.goto(url);return p;
}
for(const width of [320,1200])test('I16–19 mark three zero days, undo the first and return to the real form at '+width,async t=>{
  const p=await setup(t,width);
  await start(p);await p.locator('[data-slot]').last().fill('27');
  await probe(p);await fit(p);
  assert.match(await p.innerText('#stock-result'),/2024-10-13/);
  assert.match(await p.innerText('#stock-result'),/64 种/);
  assert.match(await p.innerText('#stock-actions'),/促销/);
  assert.match(await p.innerText('#stock-actions'),/缺货/);
  assert.match(await p.innerText('#stock-actions'),/暂不归因/);
  assert.match(await p.innerText('#stock-options'),/有货.*再查促销/);
  await press(p,'stock-why');await fit(p);
  const firstDay=p.locator('#stock-paths li');
  assert.equal(await firstDay.count(),6);
  assert.match(await firstDay.first().innerText(),/178.*64.*2\.78/);
  assert.match(await firstDay.last().innerText(),/210.*64.*3\.28/);
  if(width===320)assert.deepEqual(await firstDay.evaluateAll(rows=>rows.map(el=>
    el.children[1]!.getBoundingClientRect().top-el.getBoundingClientRect().top).map(n=>Math.round(n)))
    .then(a=>[new Set(a).size,a.every(n=>n>20)]),[1,true]);
  await press(p,'stock-why');
  assert.match(await p.innerText('#stock-review'),/不代表概率/);
  assert.doesNotMatch(await p.innerText('#stock-review'),/%/);
  assert.match(await p.innerText('#stock-review'),/未证实.*省时/);
  assert.match(await p.innerText('#stock-result'),/等权试算/);
  assert.equal(await p.locator('#stock-flags fieldset').count(),6);
  const first=p.locator('#stock-flag-0-unknown');
  await first.focus();await first.press('ArrowRight');
  assert.ok(await p.isChecked('#stock-flag-0-zero'));
  assert.match(await p.innerText('#stock-result'),/2024-10-14/);
  await select(p,1,'zero');await select(p,2,'zero');
  assert.match(await p.innerText('#stock-result'),/8 种/);
  assert.match(await p.innerText('#stock-result'),/一致/);
  assert.ok(await p.isVisible('#stock-jump'));
  assert.equal(await p.isVisible('#stock-why'),false);
  assert.equal(await p.locator('#stock-paths li').count(),0);
  await press(p,'stock-back');
  assert.equal(await p.evaluate(()=>document.activeElement?.id),'stock-result');
  assert.match(await p.innerText('#stock-jump'),/实际/);
  assert.match(await p.innerText('#stock-actions'),/缺货/);
  assert.doesNotMatch(await p.innerText('#stock-actions'),/促销/);
  assert.deepEqual(await slots(p),['','','','','','27']);
  assert.equal(await p.inputValue('#update-source'),'');await fit(p);
  await select(p,0,'');assert.match(await p.innerText('#stock-result'),/16 种/);
  await press(p,'stock-reset');assert.match(await p.innerText('#stock-result'),/64 种/);
  await press(p,'stock-jump');
  assert.equal(await p.evaluate(()=>document.activeElement?.getAttribute('data-slot')),'0');
  assert.deepEqual(await slots(p),['','','','','','27']);
  await press(p,'cancel-update');
  assert.equal(await p.innerText('#stock-result'),'');
  assert.ok(await p.isVisible('#report'));
});
test('I18 trial and actual measurements never mix, even during preview, import and confirmation',async t=>{
  const p=await setup(t,362);await start(p);
  await press(p,'daily-demo');await p.waitForSelector('#daily-transfer');await probe(p);
  await select(p,0,'positive');assert.ok(await p.isVisible('#daily-transfer'));
  await press(p,'daily-transfer');await press(p,'preview-update');await p.waitForSelector('#confirm-update');
  const before=await p.innerText('#update-details');
  await select(p,2,'positive');assert.equal(await p.innerText('#update-details'),before);
  assert.deepEqual(await slots(p),Array(6).fill('0'));
  await press(p,'confirm-update');await p.waitForSelector('#delta');
  assert.match(await p.innerText('#verdict'),/优先核对缺货/);
  await press(p,'start-update');await p.waitForSelector('#update-note p');
  assert.equal(await p.isVisible('#stock-review'),false);
  assert.equal(await p.locator('#stock-flags fieldset').count(),0);
});
test('I17 delayed reply, worker failure, restart and scope switch leave no active simulation',async t=>{
  const p=await setup(t,700,true);await start(p);
  await press(p,'stock-run');await p.waitForFunction(()=>!!(window as any).slow);
  await press(p,'stock-toggle');await p.waitForFunction(()=>!(document.querySelector('#stock-review') as HTMLDetailsElement).open);
  await p.evaluate(()=>{(window as any).slow();(window as any).interrupt=true});
  await press(p,'stock-toggle');await press(p,'stock-run');
  await p.locator('#stock-status').filter({hasText:/中断/}).waitFor();
  assert.equal(await p.isVisible('#stock-output'),false);assert.ok(await p.isVisible('#daily-demo'));
  await probe(p);assert.match(await p.innerText('#stock-result'),/64 种/);
  await press(p,'cancel-update');await press(p,'clear');
  await press(p,'example-gap');await press(p,'start-update');await p.waitForSelector('#fill-update');
  assert.equal(await p.isVisible('#stock-review'),false);
});
test('I17 read a saved report paired with the original input, and do not alter either export',async t=>{
  const p=await setup(t);await press(p,'example-stock');await p.waitForSelector('#report');
  const saved=await save(p,'download-report'),original=await save(p,'download-input');
  await press(p,'start-update');await press(p,'stock-toggle');await probe(p);
  await select(p,0,'zero');await press(p,'cancel-update');
  assert.deepEqual(await save(p,'download-report'),saved);
  assert.deepEqual(await save(p,'download-input'),original);
  await press(p,'clear');await open(p,'saved-file',saved);await p.waitForSelector('#report');
  assert.equal(await p.isVisible('#start-update'),false);
  await open(p,'match-file',original);await press(p,'start-update');await press(p,'stock-toggle');await probe(p);
  await select(p,5,'positive');await press(p,'cancel-update');
  assert.equal(await p.isVisible('#download-report'),false);
  assert.match(await p.innerText('#summary'),/46\.8/);
  assert.match(await p.innerText('#verdict'),/暂不归因/);
});

test('I16 unrelated or large gaps leave the initial review and input controls available',async t=>{
  const p=await setup(t,320);
  await press(p,'example4');await press(p,'start-update');await press(p,'stock-toggle');
  assert.match(await p.innerText('#stock-scope'),/限 6 个缺日/);
  assert.equal(await p.isVisible('#stock-run'),false);
  assert.ok(await p.isVisible('#daily-choose'));
  assert.equal((await slots(p)).length,28);await fit(p);
});
