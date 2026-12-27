import test,{before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium,type Page,type Browser} from 'playwright-core';
import {createDesk} from '../scripts/followup/server.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {practiceRound} from '../scripts/rounds/practice.js';
import {storeWeek} from '../scripts/rounds/simulate.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
async function setup(t:TestContext,width=1200){
  const folder=await mkdtemp(join(tmpdir(),'round-ux-'));
  const service=createDesk(folder,{contextTokenCounter:await localTokenizer()});
  t.after(async()=>{await service.shutdown();await rm(folder,{recursive:true,force:true})});
  service.listen(0,'127.0.0.1');await once(service,'listening');
  const addr=service.address();assert.ok(addr&&typeof addr!=='string');
  const base='http://127.0.0.1:'+addr.port;
  const ctx=await browser.newContext({timezoneId:'Asia/Shanghai',reducedMotion:'reduce',acceptDownloads:true,
    viewport:{width,height:790}});
  ctx.setDefaultTimeout(5600);
  const errors:string[]=[],posts:{path:string;body:any}[]=[];
  ctx.on('weberror',e=>errors.push(e.error().message));
  ctx.on('request',req=>{
    if(!req.url().startsWith(base+'/')&&!req.url().startsWith('blob:'))errors.push('unexpected request');
    const url=new URL(req.url());
    if(req.method()==='POST')posts.push({path:url.pathname,body:req.postDataJSON()});
  });
  t.after(async()=>{await ctx.close();assert.deepEqual(errors,[])});
  async function open(){
    const p=await ctx.newPage();
    await p.goto(base+'/#workbench');
    await p.waitForSelector('#demo-run:enabled');
    await p.locator('#round-open').press('Enter');
    await p.waitForSelector('#round-dialog[open]');return p;
  }
  return {base,ctx,posts,open,sends:()=>posts.filter(x=>x.path==='/api/runs')};
}
const see=(p:Page,s:string,text:string|RegExp)=>p.locator(s).filter({hasText:text}).waitFor();
const file=(text:string)=>({name:'单店.csv',mimeType:'text/csv',buffer:Buffer.from(text)});
async function fits(p:Page){
  const wide=await p.evaluate(()=>['#round-dialog','#round-work','#round-dialog .rk-scroll'].filter(s=>{
    const element=document.querySelector(s);return element&&element.scrollWidth>element.clientWidth+1;
  }));
  assert.deepEqual(wide,[]);
}
const select=(p:Page,i:number)=>p.locator('#round-list input[type=checkbox]').nth(i).press('Space');
async function practice(p:Page){
  await p.click('#round-practice');await see(p,'#round-summary','栖木');
  assert.equal(await p.locator('#round-list input:checked').count(),0);
}
async function preview(p:Page){
  await p.click('#round-preflight');await p.waitForSelector('#round-launch:visible');
}
async function done(p:Page,n:number){
  await p.waitForFunction(n=>document.querySelectorAll('#round-tasks [data-state="completed"]').length===n,n);
}
test('S01–S10: review priorities, preflight an explicit subset, then open the exact report without writing any ledger item',async t=>{
  const {base,open,sends,posts}=await setup(t);
  const p=await open();
  await practice(p);
  await see(p,'#round-summary','8');await see(p,'#round-summary','6');
  await p.locator('#round-excluded summary').press('Enter');await see(p,'#round-excluded','缺报');
  assert.equal(await p.isDisabled('#round-preflight'),true);
  assert.match(await p.locator('#round-list label').first().innerText(),/餐盘-03/);
  await select(p,1);await select(p,2);await see(p,'#round-picked','218');
  assert.equal(posts.length,0);
  await p.click('#round-stable');
  assert.match(await p.locator('#round-list label').first().innerText(),/保温壶-02/);
  await p.locator('#round-list summary').first().press('Enter');
  await see(p,'#round-list','84');
  assert.equal(await p.locator('#round-list input:checked').count(),2);
  await p.fill('#round-search','茶壶');await see(p,'#round-picked','晨光杯-01');await see(p,'#round-picked','保温壶-02');
  assert.equal(posts.length,0);
  await preview(p);
  assert.equal(posts.length,2);assert.ok(posts.every(x=>x.path==='/api/datasets/validate'));
  assert.deepEqual(posts.map(x=>x.body.diagnosisCase.skuId).sort(),['保温壶-02','晨光杯-01']);
  for(const {body} of posts){
    assert.equal(body.synthetic,true);
    assert.ok(body.observations.every((o:any)=>o.skuId===body.diagnosisCase.skuId));
  }
  await p.locator('#round-launch').press('Enter');await done(p,2);
  assert.equal(sends().length,2);assert.equal(sends()[0]!.body.diagnosisCase.skuId,'保温壶-02');
  await see(p,'#round-progress',/已完成.*2/);await see(p,'#round-telemetry','读取');
  const item=p.locator('#round-tasks [data-state="completed"]').first();
  const id=await item.getAttribute('data-run');
  assert.ok(id);
  assert.match(await item.locator('a[download]').getAttribute('href')??'',new RegExp(id+'/report$'));
  assert.equal(await item.locator('a[target="_blank"]').getAttribute('href'),'/followup#run/'+id);
  await item.locator('[data-open]').press('Enter');
  await p.waitForSelector('#round-dialog',{state:'hidden'});
  await see(p,'#scope-sku','保温壶-02');
  await p.waitForFunction(()=>document.activeElement?.id==='result-overview');
  assert.ok(await p.locator('#result-overview').evaluate(n=>n.getBoundingClientRect().top<150));
  await p.locator('#run-identity summary').press('Enter');await see(p,'#run-identity-id',id);
  await p.click('#round-again');await done(p,2);
  await p.click('#round-new');
  assert.equal(await p.isVisible('#round-note'),false);
  await p.waitForSelector('#round-practice');assert.equal(await p.locator('#round-tasks [data-run]').count(),0);
  await p.keyboard.press('Escape');await p.waitForSelector('#round-dialog',{state:'hidden'});
  assert.equal(await p.evaluate(()=>document.activeElement?.id),'round-open');
  const desk=await fetch(base+'/api/followup/stats',{headers:{'X-Followup':'1'}});
  assert.equal((await desk.json()).totals.items,0);
  assert.equal((await (await fetch(base+'/api/runs')).json()).count,2);
});
test('S05 S06 S25–27 S34: phone, import hygiene, search, pagination, sources, source edit and partial indicators',async t=>{
  const {open,posts}=await setup(t,320);const p=await open();
  await fits(p);await practice(p);await fits(p);
  assert.equal(await p.isVisible('#round-work .rk-head'),false);
  await p.locator('#round-list summary').first().press('Enter');
  await fits(p);await p.click('#round-replace');
  const data=storeWeek('development',3).mix.text.trim().split('\n').map(x=>x.split(',').slice(0,4).join(',')).join('\n');
  await p.setInputFiles('#round-file',file(data));
  await see(p,'#round-summary','36');
  await select(p,0);
  await p.click('#round-next');assert.equal(await p.locator('#round-list input:checked').count(),0);
  for(let j=0;j<4;j++)await select(p,j);
  assert.equal(await p.locator('#round-list input:disabled').count()>0,true);
  await see(p,'#round-picked','5');
  assert.equal(posts.length,0);
  assert.equal(await p.inputValue('#round-source'),'');assert.equal(await p.inputValue('#round-updated'),'');
  await p.fill('#round-source','商品月报');await p.fill('#round-updated','2025-09-20T10:20');
  await p.fill('#round-fetched','2025-09-20T10:40');
  await p.click('#round-preflight');await see(p,'#round-error','缺列');assert.equal(posts.length,0);
  await p.check('#round-partial');await preview(p);await fits(p);
  assert.equal(posts.length,5);await see(p,'#round-review','访客');
  assert.ok(await p.isDisabled('#round-launch'));
  await p.click('#round-back');
  await p.fill('#round-source','校对版');await preview(p);assert.equal(posts.length,10);
  await p.check('#round-allow');await p.click('#round-launch');await done(p,5);await fits(p);
  assert.ok(posts.slice(5).every(x=>x.body.provenance==='校对版'));
  assert.doesNotMatch(await p.evaluate(()=>JSON.stringify([sessionStorage,localStorage])),/校对版|单店\.csv|observations|P\d\d/);
});
test('S07–S09 S28: pause unstarted work, return to the same batch, lose a single ack, then check it with no resubmission',async t=>{
  const {open,posts,sends,base}=await setup(t);const p=await open();await practice(p);
  for(let i=0;i<5;i++)await select(p,i);
  await preview(p);
  let release=()=>{},entered=0;
  const block=new Promise<void>(r=>release=r);
  await p.route(base+'/api/runs',async route=>{
    if(route.request().method()!=='POST'){await route.continue();return}
    const n=entered++;const response=await route.fetch();
    if(n<2)await block;
    if(!n)await route.abort();else await route.fulfill({response});
  });
  try{
    await p.click('#round-launch');await p.waitForSelector('#round-pause:enabled');
    await p.click('#round-pause');await see(p,'#round-progress','暂停');
    await p.click('#round-close');
    await p.click('#round-open');await see(p,'#round-progress','暂停');
    await p.waitForTimeout(120);assert.equal(sends().length,2);
  }finally{release()}
  await done(p,1);await p.waitForSelector('#round-tasks [data-state="unknown"]');
  await p.click('#round-pause');await done(p,4);
  assert.equal(sends().length,5);
  await p.click('#round-tasks [data-state="unknown"] [data-retry]');await done(p,5);
  assert.equal(sends().length,5);assert.equal(posts.filter(x=>x.path==='/api/runs/receipt').length,1);
  await see(p,'#round-telemetry',/回执核对.*1/);
});
test('S01 S09 S34: two tabs submitting one synthetic selection reuse real tasks, never log customer data',async t=>{
  const {open,base,sends}=await setup(t);
  const tabs=await Promise.all([open(),open()]);
  await Promise.all(tabs.map(async p=>{
    await practice(p);await select(p,0);await select(p,2);await preview(p);
  }));
  await Promise.all(tabs.map(p=>p.click('#round-launch')));
  await Promise.all(tabs.map(p=>done(p,2)));
  assert.equal(sends().length,4);
  const ids=await Promise.all(tabs.map(p=>p.locator('[data-run]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-run')))));
  assert.deepEqual(ids[0],ids[1]);
  const stats=await (await fetch(base+'/api/operations')).json();
  assert.equal(stats.counts.accepted,2);assert.equal(stats.sharing.activeJoins+stats.sharing.reportJoins,2);
});
test('S01 S02 S05: late file, invalid store, active single-item source and a malicious identifier',async t=>{
  const {open,posts}=await setup(t);const p=await open();
  await p.evaluate(()=>{
    const read=File.prototype.text;
    File.prototype.text=function(){return this.size===3?new Promise(resolve=>{(window as any).lateFile=resolve}):read.call(this)};
  });
  await p.setInputFiles('#round-file',file('abc'));
  await p.waitForFunction(()=>!!(window as any).lateFile);
  await p.setInputFiles('#round-file',file(practiceRound().text.replace('栖木家居','另一个店')));
  await see(p,'#round-error','门店');
  await p.evaluate(()=>(window as any).lateFile('wrong'));
  await see(p,'#round-error','门店');assert.equal(posts.length,0);
  await p.keyboard.press('Escape');
  const text=(await readFile('web/data/multi-product.csv','utf8')).replaceAll('青瓷杯-01','<img src=x>');
  await p.setInputFiles('#csv-file',file(text));await p.waitForSelector('#csv-scope:enabled');
  await p.click('#round-open');await p.click('#round-current');await see(p,'#round-list','<img src=x>');
  assert.equal(await p.locator('#round-list img').count(),0);assert.equal(posts.length,0);
  await p.keyboard.press('Escape');
  assert.equal(await p.evaluate(()=>document.querySelector<HTMLInputElement>('#csv-file')?.files?.length),1);
});

test('S39–42: keep a fragile day pair with its report and do not mix it into another SKU',async t=>{
  const {open}=await setup(t);const p=await open();
  await practice(p);
  await select(p,1);await preview(p);await p.click('#round-launch');await done(p,1);
  await see(p,'#round-tasks','2026-02-06');await see(p,'#round-tasks','2026-02-13');
  await p.click('#round-tasks [data-open]');
  await see(p,'#round-note','2026-02-06');await see(p,'#round-note','2026-02-13');
  await see(p,'#round-note','持平');
  await p.locator('#round-again').press('Enter');
  await p.waitForSelector('#round-dialog[open]');
  assert.equal(await p.locator('#round-tasks [data-open]').evaluate(n=>n===document.activeElement),true);
  await p.keyboard.press('Escape');
  await p.selectOption('#demo-sample','02');await p.click('#demo-run');
  await p.waitForFunction(()=>document.querySelector('#scope-sku')?.textContent!=='晨光杯-01'&&
    !document.querySelector<HTMLElement>('#result-overview')?.hidden);
  assert.equal(await p.isVisible('#round-note'),false);
  assert.equal(await p.textContent('#round-note'),'');
});
test('S41–S42: a stale item stays in the list and a late report never moves focus against the user',async t=>{
  const {open,base}=await setup(t);const p=await open();
  await practice(p);await select(p,0);await preview(p);await p.click('#round-launch');await done(p,1);
  const item=p.locator('#round-tasks [data-open]').first();
  const id=await item.getAttribute('data-open'),url=base+'/api/runs/'+id;
  await p.route(url,route=>route.fulfill({status:404,json:{code:'RUN_GONE'}}),{times:1});
  await item.click();await see(p,'#round-error','保存');assert.ok(await p.isVisible('#round-dialog'));
  let n=0,release=()=>{};const hold=new Promise<void>(r=>release=r);
  await p.route(url,async route=>{
    const response=await route.fetch();
    if(++n===2)await hold;
    await route.fulfill({response});
  });
  try{
    await item.click();await p.waitForSelector('#round-dialog',{state:'hidden'});
    await p.locator('#csv-source').focus();await p.keyboard.type('ABC');
  }finally{release()}
  await see(p,'#round-note','返回本批');
  assert.equal(await p.evaluate(()=>document.activeElement?.id),'csv-source');
  assert.equal(await p.inputValue('#csv-source'),'ABC');
});

async function downloadBatch(p:Page){
  const [d]=await Promise.all([p.waitForEvent('download'),p.locator('#round-save').press('Enter')]);
  assert.match(d.suggestedFilename(),/^store-round-[a-f0-9]{12}\.json$/);
  const bytes=await readFile(await d.path());
  const parsed=JSON.parse(bytes.toString());
  assert.equal(d.suggestedFilename(),'store-round-'+parsed.sha256.slice(0,12)+'.json');
  return {bytes,data:parsed.data};
}
const jsonFile=(buffer:Buffer)=>({name:'archive.json',mimeType:'application/json',buffer});

test('S44–49 S53: private snapshot after removal, lossless individual download, read-only reopening and original file check',async t=>{
  const {base,open,posts}=await setup(t,320);
  const p=await open();await practice(p);
  for(const i of [1,2,4])await select(p,i);
  await preview(p);await p.click('#round-launch');await done(p,3);
  const ids=await p.locator('#round-tasks [data-run]').evaluateAll(list=>list.map(node=>node.getAttribute('data-run')));
  const originals=await Promise.all(ids.map(async id=>(await fetch(base+'/api/runs/'+id+'/report')).json()));
  const n=posts.length;
  let denied=0;
  await p.route(base+'/api/runs/**',route=>{denied++;return route.abort()});
  await see(p,'#round-save','3');await fits(p);
  const {bytes,data}=await downloadBatch(p);
  assert.equal(data.selected,3);
  assert.deepEqual(data.rows.map((row:any)=>row.report),originals);
  assert.equal(denied,0);assert.equal(posts.length,n);
  assert.ok(!bytes.includes(Buffer.from('酱碟-06'))&&!bytes.includes(Buffer.from('梁经理')));
  await p.click('#round-new');await p.click('#round-restore');
  await p.setInputFiles('#saved-json',jsonFile(bytes));
  await see(p,'#saved-body','晨光杯-01');await see(p,'#saved-body','只读');
  assert.equal(await p.locator('.sv-card').count(),3);
  await fits(p);await p.locator('.sv-card details[data-pairs] summary').first().press('Enter');
  await see(p,'.sv-card details[data-pairs][open]','2026-02-06');
  await fits(p);
  const [d]=await Promise.all([p.waitForEvent('download'),p.locator('.sv-card [download]').first().click()]);
  assert.equal(d.suggestedFilename(),'diagnosis-report-'+ids[0]+'.json');
  assert.deepEqual(JSON.parse(await readFile(await d.path(),'utf8')),originals[0]);
  await p.setInputFiles('#saved-csv',file(practiceRound().text));
  await see(p,'#saved-compare-status','3 款相符');
  assert.equal(denied,0);assert.equal(posts.length,n);
  await p.locator('#saved-clear').press('Enter');assert.equal(await p.textContent('#saved-body'),'');
  assert.equal(await p.evaluate(()=>document.activeElement?.id),'saved-pick');
  await p.click('#round-restore-back');await p.waitForSelector('#round-practice');
  assert.doesNotMatch(await p.evaluate(()=>JSON.stringify([localStorage,sessionStorage])),/晨光杯|梁经理|observations|archive\.json/);
  const desk=await fetch(base+'/api/followup/stats',{headers:{'X-Followup':'1'}});
  assert.equal((await desk.json()).totals.items,0);
});
test('S44–46: confirming the selection twice cannot save pending items or double download',async t=>{
  const {open,base}=await setup(t);const p=await open();await practice(p);
  for(const i of [0,1,2,3])await select(p,i);
  await preview(p);
  let release=()=>{},n=0;const held=new Promise<void>(r=>release=r);
  await p.route(base+'/api/runs',async route=>{
    const req=route.request();
    if(req.method()!=='POST'){await route.continue();return}
    const k=n++;
    if(k>0)await held;
    await route.continue();
  });
  try{
    await p.click('#round-launch');await done(p,1);
    await see(p,'#round-save-info','3 款未包含');
    let downloads=0;p.on('download',()=>{downloads++});
    const [d]=await Promise.all([p.waitForEvent('download'),p.evaluate(()=>{
      const btn=document.querySelector<HTMLButtonElement>('#round-save')!;btn.click();btn.click();
    })]);
    assert.equal(downloads,1);
    const {data}=JSON.parse(await readFile(await d.path(),'utf8'));
    assert.equal(data.rows.length,1);assert.equal(data.selected,4);
    assert.equal(data.rows[0].report.diagnosisCase.skuId,'餐盘-03');
    assert.doesNotMatch(JSON.stringify(data),/晨光杯|随行杯|保温壶/);
  }finally{release()}
  await done(p,4);
  await see(p,'#round-save-status','新增');
  const {data}=await downloadBatch(p);
  assert.equal(data.rows.length,4);assert.equal(data.selected,4);
});
test('S46 S53: closing the dialog during a delayed digest suppresses the old download and unlocks the next batch',async t=>{
  const {open}=await setup(t);const p=await open();await practice(p);
  await select(p,1);await preview(p);await p.click('#round-launch');await done(p,1);
  await p.evaluate(()=>{
    const prior=crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest=async(...args)=>{crypto.subtle.digest=prior;
      await new Promise<void>(resolve=>{(window as any).continueSave=resolve});
      return prior(...args)};
  });
  let downloads=0;p.on('download',()=>{downloads++});
  await p.click('#round-save');await p.waitForFunction(()=>!!(window as any).continueSave);
  await p.keyboard.press('Escape');
  await p.waitForSelector('#round-dialog',{state:'hidden'});await p.click('#round-open');
  await p.evaluate(()=>(window as any).continueSave());await p.waitForTimeout(130);
  assert.equal(downloads,0);
  assert.equal((await downloadBatch(p)).data.rows.length,1);
  assert.equal(downloads,1);
});

for(const width of [320,1280])test('S73–82: local trade-offs, reversible adoption, stage gates and no hidden writes at '+width,async t=>{
  const {open,sends,posts}=await setup(t,width);
  const p=await open();await practice(p);
  const plan=p.locator('#round-plan'),apply=p.locator('#round-adopt'),undo=p.locator('#round-undo');
  assert.equal(await plan.getAttribute('open'),null);
  await select(p,1);
  await p.fill('#round-search','茶壶');
  await plan.locator('summary').press('Enter');
  await see(p,'#round-offer','358');await fits(p);
  await p.selectOption('#round-slots','2');
  for(const s of ['260','234','238','22','70','154','餐盘-03','保温壶-02'])await see(p,'#round-offer',s);
  await see(p,'#round-diff','晨光杯-01');await see(p,'#round-diff','1 款');await see(p,'#round-diff','120');
  await see(p,'#round-plan','全店');
  assert.ok(await undo.isHidden());assert.equal(posts.length,0);
  await apply.press('Enter');
  await see(p,'#round-picked','238');
  assert.equal(await p.locator('#round-list input:checked').count(),0);
  assert.ok(await apply.isDisabled());assert.ok(await undo.isVisible());await fits(p);
  await p.selectOption('#round-floor','95');
  await see(p,'#round-offer','260');await see(p,'#round-picked','238');
  await undo.press('Enter');
  await see(p,'#round-picked','晨光杯-01');
  await p.fill('#round-search','');await p.selectOption('#round-floor','90');
  await apply.press('Enter');
  assert.equal(await p.locator('#round-list input:checked').count(),2);
  await select(p,1);assert.ok(await undo.isHidden());
  await see(p,'#round-picked','358');await apply.press('Enter');
  assert.equal(posts.length,0);await preview(p);assert.equal(posts.length,2);
  await p.click('#round-back');await see(p,'#round-picked','238');await fits(p);
  await preview(p);assert.equal(sends().length,0);await p.click('#round-launch');await done(p,2);
  assert.deepEqual(sends().map(x=>x.body.diagnosisCase.skuId).sort(),['保温壶-02','餐盘-03']);
  assert.equal(posts.length,6);await fits(p);
  await p.click('#round-new');await practice(p);
  assert.equal(await plan.getAttribute('open'),null);assert.ok(await undo.isHidden());
  assert.equal(await p.inputValue('#round-slots'),'3');
  assert.equal(await p.inputValue('#round-floor'),'90');
});

test('S74–76: recompute per file, no recommendation without candidates and no executable SKU markup',async t=>{
  const {open,posts}=await setup(t,360);
  const p=await open();
  const header='日期,门店ID,商品SKU,成交件数';
  const rows=(name:string,v:number)=>Array.from({length:14},(_,i)=>
    ['2026-01-'+String(i+1).padStart(2,'0'),'商店',name,i<7?20:v].join(','));
  const content=(v:number)=>[header,...rows('A',20),...rows('<img src=x>',v)].join('\n');
  await p.setInputFiles('#round-file',file(content(20)));await see(p,'#round-list','没有达到');
  assert.ok(await p.isHidden('#round-plan'));
  await p.click('#round-replace');
  await p.setInputFiles('#round-file',file(content(12)));
  await see(p,'#round-list','<img src=x>');
  await p.locator('#round-plan summary').press('Space');
  await see(p,'#round-offer','<img src=x>');
  assert.equal(await p.locator('#round-slots option').count(),1);
  await p.click('#round-adopt');assert.equal(await p.locator('#round-dialog img').count(),0);
  assert.ok(await p.isVisible('#round-undo'));await fits(p);
  await p.click('#round-replace');await practice(p);
  assert.ok(await p.isHidden('#round-undo'));assert.equal(posts.length,0);
  assert.ok(!(await p.locator('#round-plan').textContent())?.includes('<img src=x>'));
});

test('S80–82: excessive frontiers offer only the stated fallback, editable without reordering the search page',async t=>{
  const {open,posts}=await setup(t,340);
  const p=await open();
  const csv=['日期,门店ID,商品SKU,成交件数'];
  for(let i=0;i<600;i++)for(let j=0;j<14;j++)csv.push(['2026-02-'+String(j+1).padStart(2,'0'),'D','X'+i,
    j===0?10000-2*i:j===1?i:0].join(','));
  await p.setInputFiles('#round-file',file(csv.join('\n')));
  await see(p,'#round-summary','600');await p.click('#round-next');await see(p,'#round-page','第 2 / 75');
  await p.click('#round-plan summary');await p.selectOption('#round-slots','5');await p.selectOption('#round-floor','80');
  await see(p,'#round-offer','未完成优化');await see(p,'#round-offer','80,000');
  await p.locator('#round-adopt').press('Enter');
  await see(p,'#round-picked','49,990');await see(p,'#round-page','第 2 / 75');
  assert.equal(await p.locator('#round-list input:disabled').count(),8);
  await p.locator('#round-undo').press('Enter');await see(p,'#round-picked','最多 5 款');
  await p.selectOption('#round-floor','100');await see(p,'#round-offer','精确比较');
  assert.ok(await p.isDisabled('#round-preflight'));assert.equal(posts.length,0);await fits(p);
});
