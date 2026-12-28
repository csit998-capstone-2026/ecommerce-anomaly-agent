import {before,after,test,type TestContext} from 'node:test';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {chromium,type Page,type Browser} from 'playwright-core';
import {service} from '../scripts/local-parity/service.ts';
let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
const url=pathToFileURL(resolve('offline/diagnose.html')).href;
async function load(t:TestContext,width:number,delay=false){
  const p=await browser.newPage({offline:true,locale:'zh-CN',timezoneId:'Asia/Shanghai',viewport:{width,height:790}});
  p.setDefaultTimeout(5000);
  const errors:string[]=[];
  p.on('request',r=>{if(!r.url().startsWith('blob:')&&r.url()!==url)errors.push('request')});
  p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  t.after(async()=>{await p.close();assert.deepEqual(errors,[])});
  if(delay)await p.addInitScript(()=>{
    const Former=window.Worker;
    (window as any).Worker=class extends Former{
      constructor(...args:any[]){
        super(args[0],args[1]);
        this.addEventListener('message',e=>{
          if(!e.data.data?.file||(window as any).held)return;
          e.stopImmediatePropagation();
          (window as any).held=()=>this.dispatchEvent(new MessageEvent('message',{data:e.data}));
        });
      }
    };
  });
  await p.goto(url);
  assert.ok(await p.isVisible('#open-pair'));
  return p;
}
const choose=(p:Page,id:string,raw:string)=>p.setInputFiles('#'+id+'-file',{name:'版本.json',
  mimeType:'application/json',buffer:Buffer.from(raw)});
async function download(p:Page,id:string){
  const saved=p.waitForEvent('download');await p.press('#'+id,'Enter');
  const f=await saved;
  if(id==='save-pair')assert.match(f.suggestedFilename(),/对照/);
  return readFile(await f.path(),'utf8');
}
async function correct(p:Page){
  await p.press('#example-gap','Enter');await p.waitForSelector('#report');
  assert.ok(!await p.isVisible('#save-pair'));
  await p.press('#start-update','Enter');await p.waitForSelector('#fill-update');await p.press('#fill-update','Enter');
  await p.press('#preview-update','Enter');await p.waitForSelector('#confirm-update');await p.press('#confirm-update','Enter');
  await p.waitForSelector('#save-pair');assert.match(await p.innerText('#delta'),/原件.*未查询|未读.*原件/);
}
async function ask(p:Page){
  await p.fill('#question','补查后结论有什么变化？');await p.press('#question','Enter');
  await p.waitForSelector('[data-answer]');
  return p.innerText('[data-answer]');
}
for(const width of [320,1280])test('L60–67: one file, verified two-report replay, current-only evidence, separate single-report behavior at '+width,async t=>{
  const p=await load(t,width);
  await correct(p);
  const answer=await ask(p);
  assert.match(answer,/暂不归因/);assert.match(answer,/支付转化/);assert.match(answer,/11-04/);
  assert.doesNotMatch(answer,/无法核对上版/);
  const raw=await download(p,'save-pair');
  const x=JSON.parse(raw);
  assert.equal(x.schema,'commerce.diagnosis-pair.v1');assert.doesNotMatch(raw,/补查后结论有什么变化/);
  await p.reload();await choose(p,'pair',raw);await p.waitForSelector('#report');
  assert.equal(await p.getAttribute('#report','data-phase'),'paired');
  assert.equal(await p.locator('[data-answer]').count(),0);
  assert.equal(await p.isVisible('#match'),false);
  assert.match(await p.innerText('#edition'),/两版对照/);assert.match(await p.innerText('#delta'),/38\.9/);
  assert.equal(await ask(p),answer);
  assert.match(await p.innerText('#start-update'),/核对范围/);
  assert.doesNotMatch(await p.innerText('#start-update'),/补充缺报|可补 1/);
  for(const [key,expected] of Object.entries({'previous-input':x.previous.input,'previous-report':x.previous.report,
    'download-report':x.current.report,'download-input':x.current.input,'save-pair':x}))
    assert.deepEqual(JSON.parse(await download(p,key)),expected);
  await p.press('#operations>summary','Enter');
  assert.doesNotMatch(await p.innerText('#ops-content'),/毫秒/);
  await p.press('#meter>summary','Enter');await p.waitForSelector('#meter-choice');
  await p.press('[data-proof]','Enter');await p.waitForSelector('#proof');await p.keyboard.press('Escape');
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await p.emulateMedia({media:'print'});assert.doesNotMatch(await p.innerText('body'),/保存两版对照|未查询资料|补查后结论有什么变化/);
  await p.emulateMedia({media:'screen'});await p.click('#clear');
  const broken=structuredClone(x);broken.current.report.revision.previous.missing++;
  await choose(p,'pair',JSON.stringify(broken));await p.waitForSelector('#error');
  assert.equal(await p.isVisible('#report'),false);assert.equal(await p.innerText('#delta-body'),'');
  await choose(p,'saved',JSON.stringify(x.current.report));await p.waitForSelector('#report');
  assert.ok(!await p.isVisible('#delta'));assert.match(await ask(p),/无法核对上版/);
});
test('L64: duplicate exports coalesce, clear discards a held package and late download',async t=>{
  const p=await load(t,690,true);let downloads=0;p.on('download',()=>downloads++);
  await correct(p);
  await p.locator('#save-pair').evaluate((e:HTMLButtonElement)=>{e.click();e.click()});
  await p.waitForFunction(()=>!!(window as any).held);
  assert.ok(await p.isDisabled('#save-pair'));
  await p.click('#clear');await p.click('#example2');await p.waitForSelector('#report');
  await p.evaluate(()=>(window as any).held());
  await p.press('#operations>summary','Enter');await p.press('#meter>summary','Enter');await p.waitForSelector('#meter-choice');
  assert.equal(downloads,0);assert.equal(await p.isVisible('#delta'),false);assert.equal(await p.isVisible('#error'),false);
});
test('L65: a verified pair continues with only the two latest originals and reports',async t=>{
  const p=await load(t,510);
  const raw=await readFile('examples/two-price-gaps.json','utf8');
  await choose(p,'input',raw);await p.click('#run');await p.waitForSelector('#report');
  let second;
  for(const n of [1,2]){
    await p.click('#start-update');await p.waitForSelector('#update-form');
    await p.locator('[data-slot]').first().fill('415');
    await p.fill('#update-source','核实价格');
    await p.fill('#update-time','2024-11-20T22:00');await p.fill('#update-fetched','2024-11-20T23:00');
    const parent=await p.getAttribute('#identity','data-run');
    await p.click('#preview-update');await p.click('#confirm-update');
    await p.waitForSelector('#update',{state:'hidden'});
    await p.waitForFunction(id=>document.querySelector('#identity')?.getAttribute('data-run')!==id,parent);
    await p.waitForSelector('#save-pair');
    const file=await download(p,'save-pair'),body=JSON.parse(file);
    assert.equal(body.current.report.revision.sequence,n);
    assert.match(await p.innerText('#start-update'),n===1?/可补 1 项/:/核对范围/);
    if(n===1)second=body.current;
    else assert.deepEqual(body.previous,second);
    await p.click('#clear');await choose(p,'pair',file);await p.waitForSelector('#report');
    assert.equal(await p.getAttribute('#report','data-phase'),'paired');
  }
});

test('L67: parent from the actual full-tokenizer HTTP service, then pair the offline correction and re-open',async t=>{
  const p=await load(t,720),api=await service(true);
  try{
    const input=JSON.parse(await readFile('data/rehearsal/gap.json','utf8'));
    const {report}=await api.issue(input);
    await choose(p,'saved',JSON.stringify(report));await p.waitForSelector('#report');
    await choose(p,'match',JSON.stringify(input));
    await p.waitForSelector('#start-update');
    await p.click('#start-update');await p.click('#fill-update');await p.click('#preview-update');
    await p.click('#confirm-update');await p.waitForSelector('#save-pair');
    const raw=await download(p,'save-pair'),obj=JSON.parse(raw);
    assert.equal(obj.previous.report.tokenAccounting,'provided-counter');
    assert.deepEqual(obj.previous.report,report);assert.equal(obj.current.report.tokenAccounting,'heuristic');
    await p.click('#clear');await choose(p,'pair',raw);await p.waitForSelector('#report');
    assert.equal(await p.getAttribute('#report','data-phase'),'paired');
    assert.match(await ask(p),/支付转化/);
    await p.click('#clear');await p.click('#example2');await p.waitForSelector('#report');
    assert.doesNotMatch(await p.innerText('#start-update'),/核对范围|可补 1/);
  }finally{await api.close()}
});
