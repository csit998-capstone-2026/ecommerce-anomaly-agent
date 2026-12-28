import assert from 'node:assert/strict';
import {once} from 'node:events';
import {test,before,after,type TestContext} from 'node:test';
import {chromium,type Browser} from 'playwright-core';
import {createAppServer,type RunStoreOptions} from '../src/server.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser?.close()});

async function workbench(t:TestContext, options:RunStoreOptions={}) {
  const server=createAppServer(options);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  assert.ok(address&&typeof address!=='string');
  const base='http://127.0.0.1:'+address.port;
  const page=await browser.newPage({reducedMotion:'reduce'});
  const failures:string[]=[];
  page.on('pageerror',e=>failures.push(e.message));
  t.after(async()=>{
    await page.close();
    server.closeAllConnections();server.close();
    assert.deepEqual(failures,[]);
  });
  page.setDefaultTimeout(5000);
  await page.goto(base+'/#workbench');
  await page.locator('#api-status:not(.loading)').waitFor();
  return {page,base};
}

test('R7: lost POST response retries the same intention and a deliberate new run changes keys',async t=>{
  const {page,base}=await workbench(t);
  const calls:Record<string,string>[]=[];
  const lookups:Record<string,string>[]=[];
  await page.route('**/api/runs/receipt',async route=>{
    lookups.push(route.request().headers());
    await route.continue();
  });
  await page.route('**/api/runs',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    calls.push(route.request().headers());
    if(calls.length!==1)return route.continue();
    await route.fetch();
    await route.abort('failed');
  });
  await page.click('#demo-run');
  await page.waitForSelector('#run-error');
  assert.ok(calls[0]!['idempotency-key']);
  assert.match(calls[0]!['x-input-version']!,/^[a-f0-9]{64}$/);
  assert.match(await page.innerText('#run-button'),/重试/);
  await page.click('#run-button');
  await page.waitForSelector('#report-link:visible');
  assert.equal(calls.length,1);
  assert.equal(lookups.length,1);
  assert.equal(lookups[0]!['idempotency-key'],calls[0]!['idempotency-key']);
  assert.equal((await (await fetch(base+'/api/runs')).json()).count,1);
  const oldHref=await page.getAttribute('#report-link','href');
  await page.click('#run-button');
  await page.waitForSelector('#report-link:visible');
  assert.equal(calls.length,2);
  assert.notEqual(calls[1]!['idempotency-key'],calls[0]!['idempotency-key']);
  assert.notEqual(await page.getAttribute('#report-link','href'),oldHref);
  assert.equal((await (await fetch(base+'/api/runs')).json()).count,2);
});

test('R4/R5: cancel a running diagnosis, keep downloads hidden and inspect aggregate activity',async t=>{
  const stop=Promise.withResolvers<void>();t.after(()=>stop.resolve());
  const {page}=await workbench(t,{diagnose:async(c,a,o)=>{
    await stop.promise;return diagnoseWithTools(c,a,o);
  }});
  await page.click('#demo-run');
  await page.waitForSelector('#run-cancel:visible');
  await page.click('#run-cancel');
  await page.locator('#run-status').filter({hasText:'已取消'}).waitFor();
  assert.match(await page.innerText('#run-progress'),/已取消.*未生成报告/s);
  assert.doesNotMatch(await page.innerText('#run-progress'),/等待|分析完成/);
  assert.equal(await page.locator('#run-progress .done').count(),1);
  assert.equal(await page.isVisible('#report-link'),false);
  assert.equal(await page.isVisible('#run-cancel'),false);
  assert.equal(await page.isEnabled('#run-button'),true);
  stop.resolve();
  await page.click('#operations summary');
  await page.locator('#operations-stats').filter({hasText:/已取消\s*1/}).waitFor();
  assert.doesNotMatch(await page.innerText('#operations-stats'),/run-[a-z0-9]/);
});

test('R7: preflight mismatch requires another validation, not a duplicate submit',async t=>{
  const {page}=await workbench(t);
  await page.route('**/api/runs',route=>route.request().method()==='POST'?
    route.fulfill({status:412,json:{error:'Input changed',code:'INPUT_CHANGED'}}):route.continue());
  await page.click('#demo-run');
  await page.waitForSelector('#run-error');
  assert.equal(await page.isDisabled('#run-button'),true);
  assert.match(await page.innerText('#run-error'),/预检/);
  assert.equal(await page.isEnabled('#validate-button'),true);
});

test('R7: concurrent refresh cannot regress a finished report to running, or attach an unrelated response',async t=>{
  const {page}=await workbench(t);
  await page.click('#demo-run');
  await page.waitForSelector('#report-link:visible');
  const url=(await page.getAttribute('#report-link','href'))!.replace('/report','');
  const path='**'+url;
  const entered=Promise.withResolvers<void>(), release=Promise.withResolvers<void>();
  t.after(()=>release.resolve());
  await page.route(path,async route=>{
    const original=await (await route.fetch()).json();
    entered.resolve();await release.promise;
    await route.fulfill({json:{...original,status:'running'}});
  },{times:1});
  await page.click('#run-refresh');await entered.promise;
  await Promise.all([page.waitForResponse(r=>r.url().endsWith(url)),page.click('#run-refresh')]);
  const previous=page.waitForResponse(r=>r.url().endsWith(url));release.resolve();await previous;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.isVisible('#report-link'),true);
  await page.route(path,async route=>{
    const original=await (await route.fetch()).json();
    original.dashboard.run.skuId='WRONG';
    await route.fulfill({json:original});
  },{times:1});
  await page.click('#run-refresh');
  await page.locator('#run-error').filter({hasText:/不一致/}).waitFor();
  assert.equal(await page.isVisible('#report-link'),false);
  assert.equal(await page.isVisible('#result-overview'),false);
});

test('R7: a delayed history response cannot erase newer records',async t=>{
  const {page}=await workbench(t);
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  t.after(()=>release.resolve());
  await page.route('**/api/runs',async route=>{
    entered.resolve();await release.promise;
    await route.fulfill({json:{runs:[],count:0,maxRecords:20}});
  },{times:1});
  await page.click('#history-refresh');await entered.promise;
  await page.click('#demo-run');
  await page.waitForSelector('#report-link:visible');
  await page.waitForSelector('#run-history [data-run-id]');
  const late=page.waitForResponse(r=>r.url().endsWith('/api/runs')&&r.request().method()==='GET');
  release.resolve();await late;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.locator('#run-history [data-run-id]').count(),1);
});

test('CSV quick range uses only observed dates, missing columns require opt-in, a tab reload can recover a lost response',async t=>{
  const {page,base}=await workbench(t);
  const rows=Array.from({length:18},(_,i)=>'2026-08-'+String(i+1).padStart(2,'0')+','+(i<11?'100':'45'));
  const file={name:'数据.csv',mimeType:'text/csv',buffer:Buffer.from(['日期,成交件数',...rows].join('\n'))};
  const headers:Record<string,string>[]=[];
  const lookups:{key:string;version:string}[]=[];
  await page.route('**/api/runs/receipt',async route=>{
    lookups.push({key:route.request().headers()['idempotency-key']!,version:route.request().postDataJSON().intentVersion});
    await route.continue();
  });
  await page.route('**/api/runs',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    headers.push(route.request().headers());
    if(headers.length!==1)return route.continue();
    await route.fetch();await route.abort('failed');
  });
  for(let i=0;i<2;i++){
    await page.setInputFiles('#csv-file',file);
    await page.locator('#csv-preview').filter({hasText:'18'}).waitFor();
    assert.match(await page.innerText('#csv-preview'),/5 项|5 个/);
    assert.equal(await page.inputValue('#csv-anomaly-start'),'');
    assert.equal(await page.inputValue('#csv-exported-at'),'');
    assert.equal(await page.isChecked('#csv-subset'),false);
    await page.click('#csv-last14');
    assert.equal(await page.inputValue('#csv-baseline-start'),'2026-08-05');
    assert.equal(await page.inputValue('#csv-anomaly-end'),'2026-08-18');
    assert.equal(await page.isChecked('#csv-subset'),true);
    assert.match(await page.innerText('#csv-preview'),/4 天/);
    for(const [name,value] of Object.entries({'store-id':'s1','sku-id':'a','source':'店铺汇总',
      'source-updated-at':'2026-08-19T16:20','exported-at':'2026-08-19T19:45'})){
      await page.fill('#csv-'+name,value);
    }
    await page.click('#csv-submit');
    await page.locator('#csv-status.error').filter({hasText:/缺少|勾选/}).waitFor();
    await page.check('#csv-partial');
    await page.click('#csv-submit');
    await page.locator('#run-button:enabled').waitFor();
    assert.match(await page.innerText('#validation-summary'),/84/);
    await page.click('#run-button');
    if(i===0){
      await page.waitForSelector('#run-error');
      await page.reload();
      await page.waitForSelector('#api-status:not(.loading)');
    }
  }
  await page.waitForSelector('#report-link:visible');
  assert.equal(headers.length,1);
  assert.deepEqual(lookups,[{key:headers[0]['idempotency-key'],version:headers[0]['x-input-version']}]);
  assert.equal((await (await fetch(base+'/api/runs')).json()).count,1);
});

test('a slow CSV preview cannot overwrite a newer selection or inject untrusted text',async t=>{
  const {page}=await workbench(t);
  await page.evaluate(()=>{
    const original=File.prototype.text;
    File.prototype.text=async function(){
      if(this.name==='slow.csv')await new Promise<void>(resolve=>{(window as any).releaseRead=resolve});
      return original.call(this);
    };
  });
  const file=(name:string,date:string)=>({name,mimeType:'text/csv',buffer:Buffer.from('date,units_sold,sku\n'+date+',1,<b>untrusted</b>')});
  await page.setInputFiles('#csv-file',file('slow.csv','2025-05-08'));
  await page.waitForFunction(()=>!!(window as any).releaseRead);
  await page.setInputFiles('#csv-file',file('fast.csv','2026-04-08'));
  await page.locator('#csv-preview').filter({hasText:'2026-04-08'}).waitFor();
  await page.evaluate(()=>(window as any).releaseRead());
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
  assert.doesNotMatch(await page.innerText('#csv-preview'),/2025-05-08/);
  assert.equal(await page.locator('#csv-preview b').count(),0);
  assert.equal(await page.isVisible('#csv-last14'),false);
});

test('operator results explain a measured non-event, competing factors and a later price without contradictory actions',async t=>{
  const {page}=await workbench(t);
  for(const id of ['joint','gap','timing','steady']){
    await page.selectOption('#demo-sample',id);
    await page.click('#demo-run');
    const outcome=({joint:'joint',gap:'uncertain',timing:'investigate',steady:'normal'})[id]!;
    await page.waitForSelector('#result-overview[data-outcome="'+outcome+'"]:visible');
    const banner=await page.innerText('#demo-verdict');
    const kpi=await page.innerText('#kpi-grid');
    if(id==='steady'){
      assert.match(banner,/未达到|未触发/);
      assert.doesNotMatch(banner+kpi,/证据不足|首位候选|暂不归因|未通过核验/);
      assert.match(await page.innerText('#verification-summary'),/未达到|未触发/);
      assert.doesNotMatch(await page.innerText('#verification-summary'),/调价|缺少价格/);
      assert.equal(await page.isVisible('#event-sequence'),false);
    }else if(id==='gap'){
      assert.match(banner,/起跌日/);
    }else{
      const note=await page.innerText('#event-sequence');
      assert.match(note,/\d{4}-\d{2}-\d{2}/);
      assert.match(note,id==='joint'?/同期|同时/:/调价|价格/);
      assert.ok(await page.locator('#event-sequence a').count()>=1);
    }
    await page.locator('#run-history [data-outcome="'+outcome+'"]').first().waitFor();
  }
});

test('the workbench never waits for an unrelated evaluation and loads it only when opened',async t=>{
  const {page}=await workbench(t);
  const paths:string[]=[];
  await page.route('**/api/evaluations/**',route=>{
    paths.push(route.request().url());return route.fulfill({status:503,body:'{}'});
  });
  await page.reload();
  await page.waitForSelector('#api-status:not(.loading)');
  await page.click('#demo-run');
  await page.waitForSelector('#report-link:visible');
  assert.deepEqual(paths,[]);
  await page.click('[data-view="experiments"]');
  await page.waitForFunction(()=>document.querySelector('#experiment-provenance')?.textContent?.includes('演示'));
  assert.ok(paths.length>=2);
  await page.click('[data-view="workbench"]');
  await page.locator('#report-link').waitFor({state:'visible'});
});

test('an offline brief prints the same diagnosis with no server contact, scripts or width overflow',async t=>{
  const {page}=await workbench(t);
  const folder=await mkdtemp(join(tmpdir(),'commerce-brief-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  for(const id of ['02','joint','gap','timing','steady','uci']){
    await page.selectOption('#demo-sample',id);
    const previous=await page.getAttribute('#result-brief','href');
    await page.click('#demo-run');
    await page.waitForFunction(old=>{
      const el=document.querySelector<HTMLAnchorElement>('#result-brief');
      return !!el?.getAttribute('href')&&el.getAttribute('href')!==old;
    },previous);
    const report=await (await page.request.get(await page.locator('#result-download').evaluate((el:HTMLAnchorElement)=>el.href))).json();
    const [download]=await Promise.all([page.waitForEvent('download'),page.click('#result-brief')]);
    assert.ok(download.suggestedFilename().includes(report.runId));
    const local=join(folder,id+'.html');
    await download.saveAs(local);
    const offline=await browser.newPage({offline:true});
    t.after(async()=>{if(!offline.isClosed())await offline.close()});
    const requests:string[]=[];
    offline.on('request',r=>{if(!r.url().startsWith('file:'))requests.push(r.url())});
    await offline.goto(pathToFileURL(local).href);
    assert.equal(await offline.locator('script,iframe,form').count(),0);
    const text=await offline.innerText('body');
    assert.ok(text.includes(report.diagnosisCase.skuId));
    assert.ok(text.includes(report.verification.reason));
    assert.ok(text.includes(report.recommendation));
    if(id==='steady')assert.doesNotMatch(text,/首位候选|优先排查原因|缺货记录/);
    if(id==='uci')assert.match(text,/UCI|公开交易/);
    await offline.setViewportSize({width:360,height:820});
    assert.ok(await offline.evaluate(()=>document.documentElement.scrollWidth<=360));
    await offline.emulateMedia({media:'print'});
    const pdf=await offline.pdf({format:'A4',preferCSSPageSize:true,printBackground:true});
    const pages=(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)??[]).length;
    assert.equal(pages,1,id);
    assert.deepEqual(requests,[]);
    await offline.close();
  }
});

test('business figures agree in KPIs, bounded Q&A, cited rows and the portable brief',async t=>{
  const {page,base}=await workbench(t);
  await page.selectOption('#demo-sample','02');
  await page.click('#demo-run');
  await page.waitForSelector('#result-overview:visible');
  const kpi=await page.innerText('#kpi-grid');
  assert.match(kpi,/日均访客变化\s*-69.7%/);
  assert.match(kpi,/零库存天数\s*10 天/);
  const path=await page.getAttribute('#result-brief','href');
  const brief=await (await fetch(new URL(path!,base))).text();
  assert.match(brief,/日均访客.*下降 69.7%/);
  assert.match(brief,/零库存 10 天.*2025-06-01/);
  await page.goto(base+'/#assistant');
  const ask=async(q:string,match:RegExp)=>{
    await page.fill('#assistant-input',q);
    await page.click('#assistant-send');
    await page.waitForFunction(()=>!document.querySelector<HTMLButtonElement>('#assistant-send')?.disabled);
    const response=page.locator('.assistant-message.is-assistant').last();
    assert.match(await response.innerText(),match);
    return response.locator('.assistant-references a');
  };
  assert.equal(await (await ask('价格涨了多少？',/未查询/)).count(),0);
  const traffic=await ask('访客下降多少？',/日均访客.*下降 69.7%/);
  assert.match(await traffic.first().innerText(),/traffic_decline/);
  const stock=await ask('缺货几天？',/零库存 10 天.*2025-06-01/);
  assert.match(await stock.first().innerText(),/stockout/);
  await stock.first().click();
  await page.waitForFunction(()=>!!document.querySelector(':target'));
  assert.match(page.url(),/stockout/);
});

test('a first-time user can run a transparent example inside the assistant, ask and continue after reload',async t=>{
  const {page,base}=await workbench(t);
  await page.goto(base+'/');
  const requests:string[]=[];
  page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/api/runs'))requests.push(r.url())});
  const run=page.locator('#assistant-demo');
  assert.equal(await run.count(),1);
  assert.match(await run.innerText(),/合成示例/);
  await run.evaluate((b:HTMLButtonElement)=>{b.click();b.click()});
  await page.locator('#assistant-readings button').first().waitFor();
  assert.equal(requests.length,1);
  assert.equal(await page.isVisible('#view-assistant'),true);
  const context=await page.textContent('#assistant-context');
  assert.match(context!,/run-[0-9a-f-]+/);
  assert.match(await page.innerText('#assistant-scope'),/p-6e73ee6e.*合成/);
  assert.match(await page.innerText('#assistant-messages'),/日均销量.*下降/);
  await page.locator('#assistant-readings button').filter({hasText:'库存'}).click();
  await page.locator('.assistant-references a').first().waitFor();
  assert.match(await page.innerText('#assistant-messages'),/零库存 10 天/);
  assert.ok(await page.isVisible('#assistant-diagnosis-link'));
  await page.reload();
  await page.locator('#assistant-resume').waitFor();
  assert.match(await page.innerText('#assistant-resume'),/p-6e73ee6e/);
  assert.equal(await page.locator('.assistant-references').count(),0);
  await page.click('#assistant-resume');
  await page.waitForSelector('#assistant-readings button');
  assert.equal(await page.textContent('#assistant-context'),context);
  assert.equal(requests.length,1);
  await page.fill('#assistant-input','这是关于上一份报告的追问');
  await page.goto(base+'/#workbench');
  await page.selectOption('#demo-sample','steady');
  await page.click('#demo-run');
  await page.waitForSelector('#result-overview[data-outcome="normal"]');
  await page.goto(base+'/#assistant');
  assert.equal(await page.inputValue('#assistant-input'),'');
  assert.equal(await page.locator('.assistant-references').count(),0);
  assert.doesNotMatch(await page.innerText('#assistant-messages'),/零库存 10 天|优先排查/);
});

test('the assistant exposes recovery and will not overwrite an imported file or an unfinished CSV form',async t=>{
  const {page,base}=await workbench(t);
  await page.setViewportSize({width:375,height:760});
  await page.goto(base+'/#assistant');
  const launch=page.locator('#assistant-demo');
  assert.equal(await launch.count(),1);
  await page.route('**/api/datasets/samples/02',r=>r.abort('failed'),{times:1});
  await launch.click();
  await page.locator('#assistant-launch-note').filter({hasText:/失败/}).waitFor();
  assert.ok(await launch.isEnabled());
  assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
  await page.click('#assistant-workbench-link');
  await page.fill('#csv-store-id','draft-1');
  await page.goto(base+'/#assistant');
  assert.equal(await launch.isVisible(),false);
  assert.match(await page.innerText('#assistant-launch-note'),/导入|报表/);
  await page.goto(base+'/#workbench');
  await page.locator('#dataset-file').setInputFiles('data/mock-v1/files/examples/sample-01.json');
  await page.waitForSelector('#run-button:enabled');
  await page.goto(base+'/#assistant');
  assert.equal(await launch.isVisible(),false);
  assert.match(await page.innerText('#assistant-launch-note'),/预检|已选/);
  assert.equal(await page.inputValue('#csv-store-id'),'draft-1');
});

test('a CSV can be dropped or chosen from the keyboard. Invalid drops never replace the prior selection',async t=>{
  const {page}=await workbench(t);
  const zone=page.locator('#csv-drop');
  assert.equal(await zone.count(),1);
  const submissions:string[]=[];
  page.on('request',r=>{if(r.method()==='POST')submissions.push(r.url())});
  const drop=async(files:{name:string;size?:number}[])=>zone.evaluate((el,items)=>{
    const transfer=new DataTransfer();
    for(const f of items){
      transfer.items.add(new File([f.size?'x'.repeat(f.size):'date,units_sold\n2026-10-01,33\n2026-10-02,44'],f.name));
    }
    const event=new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer});
    el.dispatchEvent(event);
    return event.defaultPrevented;
  },files);
  assert.ok(await drop([{name:'每日销量.CSV'}]));
  await page.locator('#csv-preview').filter({hasText:/2026-10-02/}).waitFor();
  assert.match(await page.innerText('#csv-file-name'),/每日销量/);
  for(const [files,message] of [
    [[{name:'one.csv'},{name:'two.csv'}],/一份/],
    [[{name:'orders.xls'}],/CSV/],
    [[{name:'units.csv',size:1048577}],/1 MiB/]
  ] as const){
    assert.ok(await drop([...files]));
    assert.match(await page.innerText('#csv-drop-error'),message);
    assert.equal(await page.locator('#csv-file').evaluate((i:HTMLInputElement)=>i.files?.[0]?.name),'每日销量.CSV');
    assert.match(await page.innerText('#csv-preview'),/2026-10-02/);
  }
  assert.deepEqual(submissions,[]);
  await page.focus('#csv-file');
  assert.ok(await page.evaluate(()=>document.activeElement?.id==='csv-file'));
  const chooser=page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  await (await chooser).setFiles({name:'订单.csv',mimeType:'text/csv',buffer:Buffer.from('date,units_sold\n2026-11-06,12')});
  await page.locator('#csv-preview').filter({hasText:/2026-11-06/}).waitFor();
  assert.equal(await page.isVisible('#csv-drop-error'),false);
  assert.doesNotMatch(await page.innerText('#csv-file-name'),/每日销量/);
});

test('operations detail explains per-metric reads without putting business identifiers or raw labels in telemetry',async t=>{
  const {page}=await workbench(t);
  await page.click('#demo-run');
  await page.waitForSelector('#result-overview:visible');
  await page.locator('#operations>summary').click();
  await page.locator('#operations-tools').filter({hasText:/可售库存/}).waitFor();
  await page.locator('#operations-tools summary').click();
  await page.locator('#operations-tools tbody').waitFor();
  assert.equal(await page.locator('#operations-tools tbody tr').count(),3);
  assert.match(await page.innerText('#operations-tools'),/访客/);
  assert.match(await page.innerText('#operations-tools'),/P95/);
  assert.doesNotMatch(await page.innerText('#operations'),/p-6e73ee6e|run-[a-z0-9-]+|stock_on_hand/);
  await page.setViewportSize({width:360,height:800});
  assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
  await page.route('**/api/operations',r=>r.abort('failed'),{times:1});
  await page.click('#operations-refresh');
  await page.locator('#operations-stamp').filter({hasText:/无法读取/}).waitFor();
  assert.equal(await page.locator('#operations-tools tbody tr').count(),0);
});
