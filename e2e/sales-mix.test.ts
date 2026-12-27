import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {TestContext} from 'node:test';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';

async function session(t:TestContext){
  const {base,call}=await start(t);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:320,height:780},reducedMotion:'reduce'});
  p.setDefaultTimeout(6500);
  const errors:string[]=[],posts:string[]=[];
  p.on('pageerror',x=>errors.push(x.message));
  p.on('request',r=>{if(r.method()!=='GET')posts.push(r.url())});
  await p.goto(base+'/#workbench');
  const panel=p.locator('#sales-mix');
  async function importFile(file:string,changed?:(raw:any)=>void){
    await p.locator('#dataset-file:enabled').waitFor({state:'attached'});
    const raw=JSON.parse(await readFile(new URL('../'+file,import.meta.url),'utf8'));
    changed?.(raw);
    const pre=p.waitForResponse(r=>r.url().endsWith('/api/datasets/validate'));
    await p.locator('#dataset-file').setInputFiles({name:'daily.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))});
    assert.equal((await pre).status(),200);
    await p.locator('#run-button:enabled').waitFor();
    assert.equal(await panel.textContent(),'');
    const accept=p.waitForResponse(r=>r.url().endsWith('/api/runs')&&r.status()===202);
    await p.click('#run-button');
    const {runId}=await (await accept).json();
    await p.waitForSelector('#report-link[href="/api/runs/'+runId+'/report"]');
    return runId;
  }
  async function expand(){
    assert.ok(await panel.isVisible());
    assert.equal(await panel.evaluate(x=>(x as HTMLDetailsElement).open),false);
    await p.locator('#sales-mix > summary').press('Enter');
    return panel.innerText();
  }
  async function fits(){
    assert.ok(await p.evaluate(()=>{
      const box=document.querySelector('#sales-mix')!;
      return document.body.scrollWidth<=innerWidth+1&&
        [...box.querySelectorAll('*')].every(e=>!e.clientWidth||e.scrollWidth<=e.clientWidth+1);
    }));
    assert.deepEqual(errors,[]);
  }
  return {p,call,panel,posts,importFile,expand,fits};
}

test('R367–370: local arithmetic on the real market examples, no additional work or carry-over',async t=>{
  const {p,call,panel,posts,importFile,expand,fits}=await session(t);
  const id=await importFile('examples/market-late.json');
  const reportUrl='/api/runs/'+id+'/report';
  const report=(await call(reportUrl)).data;
  assert.equal(report.verification.status,'supported');
  assert.equal(report.ranking[0].cause,'traffic_decline');
  const before=(await call('/api/operations')).data.counts;
  const initial=posts.length;
  const text=await expand();
  assert.match(text,/可比日销量拆解/);
  assert.match(text,/114\.00 件.*39\.00 件/s);
  assert.match(text,/少卖 75\.00 件/);
  for(const word of ['14/14 天','10/14 天','零库存 4 天','访客','-45.00 件','每百访客支付单数','-21.84 件','每单件数','-8.16 件','多项','因果'])assert.ok(text.includes(word),word);
  await panel.locator('details > summary').press('Space');
  assert.match(await panel.innerText(),/2022-05-08.*零库存/s);
  assert.match(await panel.innerText(),/周一/);
  assert.match(await panel.innerText(),/-54\.63.*-35\.89/);
  assert.ok(!/最多挽回|造成损失|43 件的因果/.test(await panel.innerText()));
  await fits();
  assert.equal(posts.length,initial);
  assert.deepEqual((await call('/api/operations')).data.counts,before);
  assert.deepEqual((await call(reportUrl)).data,report);

  await importFile('examples/market-noise.json');
  assert.match(await expand(),/149\.00 件.*106\.00 件/s);
  assert.ok(!(await panel.textContent())!.includes('45.00 件'));
  await importFile('data/uci-replay/example.json');
  assert.ok(await panel.isHidden());
  assert.equal(await panel.textContent(),'');
  await p.click('#run-history [data-run-id="'+id+'"]');
  await p.waitForSelector('#report-link[href="'+reportUrl+'"]');
  assert.equal(await expand(),text);
  await fits();
});

test('R368: support opposing factors, mouse and keyboard, refuse sparse coverage',async t=>{
  const {p,panel,importFile,expand,fits}=await session(t);
  await importFile('data/rehearsal/basket.json');
  assert.match(await expand(),/\+153\.59 件.*-137\.42 件.*-210\.17 件/s);
  assert.equal(await p.locator('#result-overview').getAttribute('data-outcome'),'uncertain');
  await fits();
  await importFile('examples/market-late.json',data=>{
    for(const row of data.observations)if(row.metric==='stock_on_hand'&&row.observedDate>=data.diagnosisCase.anomalyWindow.start)row.value=0;
  });
  const msg=await expand();
  assert.match(msg,/可比日不足/);
  assert.doesNotMatch(msg,/少卖|访客流量 [+-]|-210\.17/);
  await panel.locator('details > summary').click();
  await fits();
});

test('R368/R372: warn when weekday and availability selection reverses direction; sticky navigation leaves details reachable',async t=>{
  const {p,panel,importFile,expand,fits}=await session(t);
  await importFile('examples/market-late.json',data=>{
   for(const x of data.observations){
     const early=x.observedDate<data.diagnosisCase.anomalyWindow.start;
     const spike=x.observedDate<'2022-04-18';
     const row={units_sold:spike?90:early?10:11,paid_orders:spike?75:9,visitors:early?110:100,
       stock_on_hand:spike?0:120,price:30,promotion_active:0};
     x.value=row[x.metric];
     if(x.metric==='stock_on_hand'&&spike){x.status='missing';x.value=null;}
   }
});
  const note=await expand();
  assert.match(note,/可比日与全期日均销量的变化方向不同/);
  assert.match(note,/多卖 14\.00 件/);
  await panel.locator('.mix-detail>summary').press('Enter');
  for(const width of [320,480,720,930,1360]){
    await p.setViewportSize({width,height:700});
    for(const selector of ['#sales-mix>summary','.mix-detail>summary']){
      const point=await p.locator(selector).evaluate(node=>{
        node.scrollIntoView({block:'start',behavior:'instant'});
        const {x,y}=node.getBoundingClientRect();
        return {y,top:node.contains(document.elementFromPoint(x+15,y+14))};
      });
      assert.ok(point.top,JSON.stringify({width,selector,...point}));
    }
    await fits();
  }
});

test('R372: a positive change in the accessible subset cannot clear an unresolved case',async t=>{
  const {p,call,panel,importFile,expand,fits}=await session(t);
  const id=await importFile('examples/market-reversal.json');
  const txt=await expand();
  assert.match(txt,/可比日与全期日均销量的变化方向不同/);
  assert.match(txt,/多卖 6\.50 件/);
  assert.match(txt,/302\.50 件.*309\.00 件/s);
  assert.ok(txt.includes('8/14 天'));
  await panel.locator('.mix-detail>summary').click();
  assert.equal(await panel.locator('.mix-days li').count(),6);
  assert.equal(await p.locator('#result-overview').getAttribute('data-outcome'),'uncertain');
  assert.equal((await call('/api/runs/'+id+'/report')).data.outcome,'uncertain');
  await fits();
});
