import {test,before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,type Browser,type Page} from 'playwright-core';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const url=pathToFileURL(resolve('offline/diagnose.html')).href;
let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
async function load(t:TestContext,width:number,eliminate=false){
  const p=await browser.newPage({offline:true,reducedMotion:'reduce',locale:'zh-CN',viewport:{width,height:784}});
  const problems:string[]=[];
  p.on('console',m=>{if(m.type()==='error')problems.push(m.text().slice(0,80))});
  p.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('blob:'))problems.push(r.method())});
  p.on('pageerror',e=>problems.push(e.message.slice(0,100)));
  t.after(async()=>{await p.close();assert.deepEqual(problems,[])});
  p.setDefaultTimeout(6000);
  if(eliminate)await p.addInitScript(()=>{
    const Original=window.Worker;
    (window as any).Worker=class extends Original{
      constructor(...args:any[]){
        super(args[0],args[1]);
        this.addEventListener('message',e=>{
          const out=e.data.data;if(!out?.rows||!out?.ids||!out.runId)return;
          if((window as any).late)return;
          out.runId='run-'+crypto.randomUUID();
          (window as any).late=()=>{this.dispatchEvent(new MessageEvent('message',{data:e.data}))};
        });
      }
    };
  });
  await p.goto(url);await p.click('#example2');await p.waitForSelector('#report');
  await p.locator('#operations > summary').press('Enter');
  assert.ok(await p.isVisible('#meter>summary'));
  return p;
}
async function file(p:Page){
  const saving=p.waitForEvent('download');await p.click('#download-report');
  return readFile(await (await saving).path(),'utf8');
}
const fit=(p:Page)=>p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1);
for(const width of [320,1280])test('L48–51: inspect fewer tokens on the current and saved report, open a citation and leave the original intact at '+width,async t=>{
  const p=await load(t,width);
  const original=await file(p);
  assert.equal(p.workers().length,1);
  await p.locator('#meter > summary').press('Enter');
  await p.waitForSelector('#meter-choice');
  assert.equal(await p.inputValue('#meter-choice'),'32');
  assert.equal(await p.locator('#meter-choice option').count(),9);
  assert.match(await p.innerText('#meter-old'),/24[\s\S]*37[\s\S]*超[出额][^0-9]*5/);
  assert.match(await p.innerText('#meter-new'),/逐句复核 27[\s\S]*剩余 5 Token/);
  assert.equal((await p.innerText('#meter-new')).match(/27/g)?.length,1);
  assert.equal(await p.locator('#meter-facts button').count(),2);
  assert.match(await p.innerText('#meter-facts'),/反证/);
  assert.match(await p.innerText('#meter-facts'),/支持/);
  assert.ok(await fit(p));
  const first=p.locator('#meter-facts button').first();
  await first.press('Enter');await p.waitForSelector('#proof');await p.keyboard.press('Escape');
  assert.equal(await p.inputValue('#meter-choice'),'32');assert.ok(await first.evaluate(x=>x===document.activeElement));
  await p.selectOption('#meter-choice','1024');
  assert.match(await p.innerText('#meter-old'),/上界|上限|至多/);
  assert.match(await p.innerText('#meter-old'),/仍需|需用/);
  assert.doesNotMatch(await p.innerText('#meter-old'),/超出|超额/);
  await p.selectOption('#meter-choice','0');
  assert.equal(await p.locator('#meter-facts button').count(),0);
  assert.match(await p.innerText('#meter-facts'),/没有|放不下|为零/);
  await p.selectOption('#meter-choice','32');assert.ok(await fit(p));
  await p.emulateMedia({media:'print'});
  assert.doesNotMatch(await p.innerText('body'),/按句核算|试算问答/);
  await p.emulateMedia({media:'screen'});
  assert.equal(await file(p),original);
  await p.click('#clear');await p.click('#example4');await p.waitForSelector('#report');
  await p.click('#operations > summary');await p.click('#meter>summary');
  // A native details toggle is queued. Wait for the empty state, not a timer.
  await p.locator('#meter-info').filter({hasText:/没有可|暂无可/}).waitFor({state:'visible'});
  assert.match(await p.innerText('#meter'),/没有可|暂无可/);
  assert.equal(await p.locator('#meter-facts button').count(),0);
  assert.equal(await p.isVisible('#meter-choice'),false);
  await p.click('#clear');
  await p.setInputFiles('#saved-file',{name:'local.json',mimeType:'application/json',buffer:Buffer.from(original)});
  await p.waitForSelector('#report');await p.click('#operations>summary');await p.click('#meter>summary');
  await p.waitForSelector('#meter-choice');assert.equal(await p.inputValue('#meter-choice'),'32');
  assert.match(await p.innerText('#meter-old'),/24[\s\S]*37/);
});
test('L51: a cross-task price preview is isolated without losing the report or contaminating a later task',async t=>{
  const p=await load(t,720,true);
  const before=await file(p);
  await p.click('#meter>summary');await p.waitForSelector('#meter-retry');
  assert.equal(await p.isVisible('#meter-choice'),false);
  assert.equal(await file(p),before);
  await p.click('#meter-retry');await p.waitForSelector('#meter-choice');
  await p.click('#clear');await p.click('#example4');await p.waitForSelector('#report');
  await p.evaluate(()=>(window as any).late());
  assert.equal(await p.getAttribute('#report','data-outcome'),'uncertain');
  assert.equal(await p.isVisible('#meter-choice'),false);
});
