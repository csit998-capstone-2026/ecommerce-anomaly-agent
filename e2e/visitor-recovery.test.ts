import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';
import {localTokenizer} from '../src/experiments/replay.ts';

async function session(t:TestContext){
  const api=await start(t,{contextTokenCounter:await localTokenizer()});
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:1280,height:810},reducedMotion:'reduce'});
  p.setDefaultTimeout(4500);
  const errors:string[]=[],actions:string[]=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{if(r.method()==='POST')actions.push(r.url())});
  t.after(()=>assert.deepEqual(errors,[]));
  await p.goto(api.base+'/#workbench');
  const box=p.locator('#visitor-sheet'),title=box.locator('summary').first();
  const demo=async(key:string)=>{
    await p.selectOption('#demo-sample',key);
    const submitted=p.waitForResponse(res=>res.url()===api.base+'/api/runs'&&res.status()===202);
    await p.click('#demo-run');
    const {statusUrl}=await (await submitted).json();
    await p.locator('#report-link[href="'+statusUrl+'/report"]').waitFor();
    return statusUrl;
  };
  const importFile=async(name:string,prepare?:(input:any)=>void)=>{
    const pre=p.waitForResponse(r=>r.url().endsWith('/api/datasets/validate')&&r.status()===200);
    const input=JSON.parse(await readFile(name,'utf8'));
    prepare?.(input);
    await p.locator('#dataset-file').setInputFiles({name:'input.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(input))});
    await pre;
    assert.equal(await box.count(),1);
    assert.equal(await box.isVisible(),false);
    assert.equal(await box.textContent(),'');
    await p.click('#run-button:enabled');
    await p.waitForSelector('#report-link:visible');
  };
  return {p,box,title,demo,importFile,actions,...api};
}

test('R520,R523–525,R540: a merchant can check the exact dates, understand the assumption and try all levels with no extra calls',async t=>{
  const {p,demo,box,title,actions,call}=await session(t);
  const path=await demo('02');
  const report=(await call(path+'/report')).data,ops=(await call('/api/operations')).data;
  const submitted=[...actions];
  assert.equal(await box.getAttribute('open'),null);
  await title.press('Enter');
  const results=box.locator('#visitor-answer');
  const text=await box.innerText();
  for(const phrase of ['有货 4 天','零库存 10 天','2,661','2,839','564.17','2,096.83','访客','试算','假设','投放','容量'])
    assert.ok(text.includes(phrase),phrase);
  assert.doesNotMatch(text,/致因比例|保证挽回|智能预测|归因百分比/);
  assert.match(text,/282\.09/);
  assert.equal(await box.locator('input:checked').inputValue(),'100');
  await box.locator('input:checked').press('ArrowLeft');
  assert.match(await results.innerText(),/423\.48/);
  await box.locator('input:checked').press('ArrowLeft');
  assert.match(await results.innerText(),/282\.19/);
  await box.locator('input:checked').press('ArrowLeft');
  assert.match(await results.innerText(),/141\.29/);
  await box.getByText('逐日核对访客与销量差额',{exact:true}).press('Enter');
  const rows=box.locator('li[data-day]');
  assert.equal(await rows.count(),14);
  assert.match(await rows.first().innerText(),/05-28.*977.*291.*172/s);
  assert.match(await rows.nth(4).innerText(),/06-01.*零库存/s);
  await box.locator('input[value="100"]').check();
  assert.match(await rows.first().innerText(),/686/);
  await box.getByText('查看对照期 7 天的访客与销量',{exact:true}).press('Enter');
  assert.equal(await box.locator('ul[aria-label="对照期每日记录"] li').count(),7);
  for(const width of [320,375,640,1024]){
    await p.setViewportSize({width,height:768});
    assert.ok(await box.evaluate(el=>document.documentElement.scrollWidth<=innerWidth+1&&
      [...el.querySelectorAll('*')].every(k=>!k.clientWidth||k.scrollWidth<=k.clientWidth+1)),String(width));
  }
  assert.deepEqual(actions,submitted);
  assert.deepEqual((await call(path+'/report')).data,report);
  const after=(await call('/api/operations')).data;
  for(const key of ['accepted','completed','reads'])assert.equal(after.counts[key],ops.counts[key]);
  assert.equal(after.adapters.calls,ops.adapters.calls);
});

test('R521,R522,R537,R543: incomplete dates, switched uploads, and a shorter history cannot keep the last estimate',async t=>{
  const {p,demo,title,box,importFile}=await session(t);
  await demo('02');await title.press('Enter');
  await box.locator('input[value="50"]').check();
  await demo('04');
  assert.equal(await box.getAttribute('open'),null);
  await title.press('Enter');
  assert.equal(await box.locator('input').count(),0);
  assert.match(await box.innerText(),/访客/);
  assert.doesNotMatch(await box.innerText(),/282\.19|564\.17|试算可补/);
  await importFile('examples/market-late.json');await title.press('Enter');
  assert.equal(await box.locator('input:checked').inputValue(),'100');
  for(const phrase of ['238','36.12','73.88','110','10 天','4 天'])assert.ok((await box.innerText()).includes(phrase),phrase);
  await importFile('examples/market-reversal.json');await title.press('Enter');
  assert.match(await box.innerText(),/11-28.*库存/);
  assert.equal(await box.locator('input').count(),0);
  await importFile('examples/synthetic-stockout.json');await title.press('Enter');
  assert.match(await box.innerText(),/2 天/);
  assert.equal(await box.locator('input').count(),0);
  assert.equal(await p.locator('#visitor-answer').count(),0);
});

test('R541–543: refresh preserves the selected scenario on one verified task, an isolated refresh clears it entirely',async t=>{
  const {p,demo,title,box,call}=await session(t);
  const path=await demo('02');
  await title.press('Enter');await box.locator('input[value="25"]').check();
  let corrupt=false;
  await p.route('**'+path,async route=>{
    const response=await route.fetch(),data=await response.json();
    if(corrupt)data.readTrail.entries[0].metric='price';
    await route.fulfill({response,json:data});
  });
  const refresh=async()=>{
    const res=p.waitForResponse(r=>r.url().endsWith(path));
    await p.click('#run-refresh');await res;
  };
  await refresh();await p.waitForSelector('#visitor-sheet[open] input[value="25"]:checked');
  assert.match(await box.innerText(),/141\.29/);
  corrupt=true;await refresh();await p.waitForSelector('#run-error:visible');
  assert.equal(await box.textContent(),'');assert.ok(!await box.isVisible());
  corrupt=false;await refresh();await p.waitForSelector('#report-link:visible');
  assert.equal(await box.getAttribute('open'),null);
  await title.press('Enter');assert.equal(await box.locator('input:checked').inputValue(),'100');
  assert.equal((await call('/api/operations')).data.counts.accepted,1);
});

test('R525,R530: keep a surplus and tiny nonzero changes visible, and match each day to its sales',async t=>{
  const {p,box,title,importFile}=await session(t);
  const simulate=async(visitors:number,after:number,units:number,closeLast=false)=>{
    await importFile('examples/market-late.json',input=>{
      for(const d of input.observations){
        const reference=d.observedDate<=input.diagnosisCase.baselineWindow.end;
        const closed=closeLast&&d.observedDate===input.diagnosisCase.anomalyWindow.end;
        const daily:Record<string,number>={
          units_sold:reference?14:closed?0:units,paid_orders:reference?12:closed?0:units,visitors:reference?visitors:after,
          stock_on_hand:closed?0:150
        };
        if(Object.hasOwn(daily,d.metric))d.value=daily[d.metric];
      }
    });
    await title.press('Enter');
  };
  await simulate(200,100,10);
  assert.match(await box.innerText(),/未读取可售库存/);
  assert.equal(await box.locator('input').count(),0);
  await simulate(200,100,10,true);
  assert.match(await box.innerText(),/超出全期差额\s+64 件/s);
  await box.getByText('逐日核对访客与销量差额',{exact:true}).press('Enter');
  assert.match(await box.locator('li[data-day]').first().innerText(),/售出 10 件/);
  await box.locator('input[value="25"]').check();
  assert.match(await box.innerText(),/仍有差额\s+33.50 件/s);
  await simulate(10000,9999,1);
  assert.match(await box.innerText(),/试算增量\s+不足 0.01 件/s);
  await box.locator('input[value="25"]').check();
  assert.match(await p.locator('#visitor-answer').innerText(),/增加访客\s+0 人次/s);
});
