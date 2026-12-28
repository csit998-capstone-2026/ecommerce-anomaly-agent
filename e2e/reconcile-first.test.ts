import {test,type TestContext} from 'node:test';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createAppServer} from '../src/server.ts';
import {localTokenizer} from '../src/experiments/replay.ts';

const name='commerce-diagnosis-pending-v1';
async function desk(t:TestContext,maxRecords=20){
  const count=await localTokenizer();
  async function start(port=0){
    const server=createAppServer({contextTokenCounter:count,maxRecords});
    server.listen(port,'127.0.0.1');await once(server,'listening');
    const address=server.address();assert.ok(address&&typeof address!=='string');
    t.after(async()=>{if(server.listening)await server.shutdown()});
    return {port:address.port,stop:()=>server.shutdown()};
  }
  const initial=await start();
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:712},reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  const posts:{path:string;key?:string;body?:any}[]=[];
  page.on('request',r=>{
    if(r.method()!=='POST'||!r.url().includes('/api/runs'))return;
    posts.push({path:new URL(r.url()).pathname,key:r.headers()['idempotency-key'],body:r.postDataJSON()});
  });
  const base='http://127.0.0.1:'+initial.port;
  await page.goto(base+'/#workbench');
  const get=async(path:string)=>(await fetch(base+path,{signal:AbortSignal.timeout(3000)})).json();
  const ops=()=>get('/api/operations');
  const pending=()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'[]'),name);
  const restart=async()=>{await initial.stop();await start(initial.port)};
  async function lose(first:'accepted'|'not sent'='accepted',kind:'diagnosis'|'supplement'='diagnosis'){
    const existing=(await pending()).length;
    const child=kind==='supplement';
    let record:any;
    if(child)await page.selectOption('#demo-sample','gap');
    await page.route(child?'**/supplements':'**/api/runs',async route=>{
      if(route.request().method()!=='POST')return route.continue();
      if(first==='accepted')record=await (await route.fetch()).json();
      await route.abort('failed');
    });
    await page.click('#demo-run');
    if(child){
      await page.click('#supplement-form summary');
      await page.click('#fill-demo');await page.click('#revision-preview');
      await page.click('#revision-confirm');
    }
    await page.waitForFunction(({key,n})=>JSON.parse(sessionStorage.getItem(key)??'[]').length===n,{key:name,n:existing+1});
    await page.waitForSelector('#demo-run:enabled');
    await page.waitForSelector(child?'#revision-feedback[data-state="error"]':'#run-error:visible');
    await page.waitForSelector('#pending-receipts:visible');
    await page.unroute(child?'**/supplements':'**/api/runs');
    if(first==='accepted'){
      assert.ok(record.runId);
      await page.waitForFunction(async path=>((await (await fetch(path)).json()).status==='completed'),record.statusUrl);
    }
    assert.equal((await pending()).length,existing+1);
    return record;
  }
  const ignore=async()=>{
    const tray=page.locator('#pending-receipts');
    if(await tray.getAttribute('open')===null)await tray.locator('summary').press('Enter');
    await tray.locator('[data-ignore-receipt]').press('Enter');
    assert.equal((await pending()).length,1);
    await tray.locator('[data-confirm-ignore]').press('Enter');
    await tray.waitFor({state:'hidden'});
    assert.equal((await pending()).length,0);
  };
  return {page,posts,pending,lose,restart,ops,ignore,get,base};
}

test('R545,R552: after a restart at the same address, a retry cannot launch a second job',async t=>{
  const {page,posts,pending,lose,restart,ops,ignore}=await desk(t);
  const first=await lose();
  const old=await pending();
  const before=await ops();
  assert.equal(before.counts.completed,1);
  await restart();
  assert.equal((await ops()).counts.accepted,0);
  const response=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/api/runs'));
  await page.locator('#run-button').press('Enter');
  const code=(await response).status();
  const after=await ops();
  t.diagnostic(JSON.stringify({code,first:before.counts.accepted,second:after.counts.accepted,
    reads:after.counts.reads,sent:posts.map(x=>x.path)}));
  assert.equal(after.counts.accepted,0);
  assert.equal(after.counts.reads,0);
  assert.equal(code,404);
  assert.equal(after.receipts.unknown,1);
  assert.deepEqual(posts[1],{path:'/api/runs/receipt',key:old[0][1],body:{intentVersion:old[0][0]}});
  await page.locator('#run-error').filter({hasText:'无法确认'}).waitFor();
  assert.match(await page.innerText('#run-error'),/忽略/);
  assert.deepEqual(await pending(),old);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  await ignore();
  assert.ok(!await page.isVisible('#run-error'));
  assert.match(await page.innerText('#run-status'),/新编号/);
  assert.match(await page.innerText('#demo-feedback'),/新编号/);
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'run-button');
  await page.locator('#run-button').press('Enter');
  await page.waitForSelector('#report-link:visible');
  assert.notEqual(await page.getAttribute('#report-link','href'),first.statusUrl+'/report');
  assert.notEqual(posts[0]!.key,posts[2]!.key);
  assert.equal((await ops()).counts.completed,1);
});

for(const kind of ['diagnosis','supplement'] as const){
  test('R548,R554,R556: '+kind+' reopens only a confirmed version with the same key and no new work',async t=>{
    const {page,posts,lose,pending,ops}=await desk(t);
    const old=await lose('accepted',kind);
    const [[version,key]]=await pending();
    const before=await ops(),history=posts.length;
    const control=page.locator(kind==='diagnosis'?'#run-button':'#revision-confirm');
    assert.match(await control.innerText(),/重试核对/);
    await control.press('Enter');
    await page.locator('#report-link[href="'+old.statusUrl+'/report"]').waitFor();
    assert.deepEqual(posts.slice(history),[{path:'/api/runs/receipt',key,body:{intentVersion:version}}]);
    assert.deepEqual(await pending(),[]);
    const after=await ops();
    assert.equal(after.receipts.found,before.receipts.found+1);
    for(const k of ['accepted','replayed','reads','completed','revisions'])assert.equal(after.counts[k],before.counts[k]);
    assert.equal(after.adapters.calls,before.adapters.calls);
  });
}

test('R547,R549: an unsent upload stays unresolved through 404 and a forced busy reply until explicitly dismissed',async t=>{
  const {page,posts,lose,pending,ops,ignore}=await desk(t);
  await lose('not sent');const old=await pending();
  for(const status of [404,409,410,429,503]){
    if(status!==404)await page.route('**/api/runs/receipt',r=>r.fulfill({status,json:{error:'internal reply, do not echo'}}),{times:1});
    const seen=page.waitForResponse(r=>r.request().method()==='POST');
    await page.click('#run-button');
    const response=await seen;
    assert.equal(response.status(),status);
    await page.locator('#run-button:enabled').waitFor();
    assert.match(await page.innerText('#run-error'),/回执|核对/);
    assert.doesNotMatch(await page.innerText('#run-error'),/internal reply/);
    assert.deepEqual(await pending(),old);
  }
  assert.ok(posts.slice(1).every(p=>p.path==='/api/runs/receipt'&&p.key===old[0][1]));
  assert.equal((await ops()).counts.accepted,0);
  await ignore();
  assert.doesNotMatch(await page.innerText('#run-button'),/重试|核对/);
  await page.click('#run-button');await page.waitForSelector('#report-link:visible');
  assert.equal((await ops()).counts.accepted,1);
});

test('R549,R557: task disappearance, invalid reports and wrong receipt type all retain the same reminder',async t=>{
  const {page,posts,pending,lose,ops}=await desk(t);
  const old=await lose();
  const key=await pending();
  for(const fault of ['kind','version','state','gone','read','changed']){
    const link=fault==='kind'||fault==='version'||fault==='state'?'/api/runs/receipt':old.statusUrl;
    await page.route('**'+link,async r=>{
      if(fault==='gone')return r.fulfill({status:404,json:{error:'no task'}});
      const response=await r.fetch();const data=await response.json();
      if(fault==='kind')data.kind='supplement';
      if(fault==='version')data.inputVersion='e'.repeat(64);
      if(fault==='state')data.status='cancelled';
      if(fault==='read')data.progress.reads++;
      if(fault==='changed')data.inputVersion='e'.repeat(64);
      await r.fulfill({response,json:data});
    },{times:1});
    const received=page.waitForResponse(r=>r.request().method()==='POST');
    await page.click('#run-button');assert.match((await received).url(),/\/receipt$/);
    await page.locator('#run-button:enabled').waitFor();
    await page.waitForSelector('#run-error:visible');
    assert.deepEqual(await pending(),key,fault);
    assert.equal(await page.isVisible('#report-link'),false);
  }
  await page.click('#run-button');
  await page.waitForSelector('#report-link:visible');
  assert.deepEqual(await pending(),[]);
  assert.equal((await ops()).counts.accepted,1);
  assert.ok(posts.slice(1).every(p=>p.path==='/api/runs/receipt'));
});

test('R550,R557: a late reconciliation cannot change a newly selected example',async t=>{
  const {page,posts,lose,pending,ops}=await desk(t);
  const original=await lose();
  const key=await pending();
  const busy=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
  t.after(()=>resume.resolve());
  await page.route('**/api/runs/receipt',async r=>{
    const response=await r.fetch();busy.resolve();await resume.promise;
    await r.fulfill({response});
  });
  await page.click('#run-button');await busy.promise;
  await page.selectOption('#demo-sample','04');
  await page.click('#demo-run');await page.waitForSelector('#report-link:visible');
  const second=await page.getAttribute('#report-link','href');
  assert.notEqual(second,original.statusUrl+'/report');
  const finished=page.waitForResponse(r=>r.url().endsWith('/receipt'));
  resume.resolve();await finished;
  await page.locator('#pending-receipts:visible').waitFor();
  assert.deepEqual(await pending(),key);
  assert.equal(await page.getAttribute('#report-link','href'),second);
  assert.deepEqual(posts.map(x=>x.path),['/api/runs','/api/runs/receipt','/api/runs']);
  assert.equal((await ops()).counts.accepted,2);
});

test('R562: a real tombstone is reported without touching the report that replaced it',async t=>{
  const {page,base,pending,lose,ops,get}=await desk(t,1);
  const dropped=await lose();
  const input=await get('/api/datasets/samples/04');
  const second=await (await fetch(base+'/api/runs',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(input)})).json();
  await page.waitForFunction(async path=>(await (await fetch(path)).json()).status==='completed',second.statusUrl);
  const saved=await get(second.statusUrl+'/report'),old=await pending();
  const before=await ops();
  assert.equal((await fetch(base+dropped.statusUrl)).status,404);
  const r=page.waitForResponse(r=>r.request().method()==='POST');
  await page.click('#run-button');
  assert.equal((await r).status(),410);
  await page.locator('#run-error').filter({hasText:'任务已不在'}).waitFor();
  assert.deepEqual(await pending(),old);
  const after=await ops();
  assert.equal(after.receipts.gone,before.receipts.gone+1);
  assert.equal(after.counts.reads,before.counts.reads);
  assert.equal(after.counts.accepted,before.counts.accepted);
  assert.deepEqual(await get(second.statusUrl+'/report'),saved);
});

test('R560–561: jump from the current file to an older reminder and leave another file intact',async t=>{
  const {page,pending,lose,posts}=await desk(t);
  await page.selectOption('#demo-sample','02');await lose('not sent');
  const [first]=await pending();
  await page.selectOption('#demo-sample','04');await lose('not sent');
  const [,second]=await pending();
  assert.notEqual(first[0],second[0]);
  await page.selectOption('#demo-sample','02');await page.click('#demo-run');
  await page.waitForSelector('#demo-run:enabled');
  await page.locator('#run-error').filter({hasText:'无法确认'}).waitFor();
  const n=posts.length;
  await page.locator('#find-receipt').press('Enter');
  const current=page.locator('#pending-receipts li[aria-current="true"]');
  assert.equal(await current.count(),1);
  assert.ok(await current.locator('[data-check-receipt]').evaluate(el=>el===document.activeElement));
  assert.match(await current.innerText(),/对应本次操作/);
  assert.equal(posts.length,n);
  const inTray=await page.innerText('#pending-receipts');
  for(const value of [...first,...second])assert.ok(!inTray.includes(value));
  await current.locator('[data-ignore-receipt]').press('Enter');
  await current.locator('[data-confirm-ignore]').press('Enter');
  assert.deepEqual(await pending(),[second]);
  assert.equal(await current.count(),0);
  assert.equal(await page.locator('#find-receipt').count(),0);
  assert.equal(posts.length,n);
});

test('R556,R560: locate a lost supplement from the exact preview, ignore nothing and keep all values',async t=>{
  const {page,posts,pending,lose}=await desk(t);
  await lose('not sent','supplement');
  const from=await page.inputValue('#supplement-source');
  const before=await pending(),n=posts.length;
  await page.locator('#find-review-receipt').press('Enter');
  assert.equal(await page.locator('#pending-receipts li[aria-current="true"]').count(),1);
  assert.ok(from);
  assert.equal(await page.inputValue('#supplement-source'),from);
  assert.deepEqual(await pending(),before);
  assert.equal(posts.length,n);
  await page.locator('[data-ignore-receipt]').press('Enter');
  await page.locator('[data-confirm-ignore]').press('Enter');
  assert.match(await page.innerText('#revision-feedback'),/新编号/);
  assert.doesNotMatch(await page.innerText('#revision-confirm'),/重试/);
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'revision-confirm');
  assert.equal(await page.inputValue('#supplement-source'),from);
  assert.equal(posts.length,n);
});

test('R550,R562: keep the current report and trial intact on a wrong manual recovery or a late reply',async t=>{
  const {page,lose,pending}=await desk(t);
  await page.selectOption('#demo-sample','04');
  const original=await lose(),saved=await pending();
  await page.selectOption('#demo-sample','02');await page.click('#demo-run');
  await page.waitForSelector('#report-link:visible');
  await page.locator('#visitor-sheet > summary').press('Enter');
  await page.locator('#visitor-sheet input[value="50"]').check();
  const current=await page.getAttribute('#report-link','href');
  await page.locator('#pending-receipts > summary').press('Enter');
  await page.click('[data-check-receipt]');
  await page.waitForSelector('[data-open-receipt]');
  await page.route('**'+original.statusUrl,async route=>{
    const response=await route.fetch(),data=await response.json();
    data.progress.reads++;
    await route.fulfill({response,json:data});
  },{times:1});
  await page.locator('[data-open-receipt]').press('Enter');
  await page.locator('#pending-receipts').filter({hasText:'保留提醒'}).waitFor();
  assert.equal(await page.getAttribute('#report-link','href'),current);
  assert.equal(await page.locator('#visitor-sheet input:checked').inputValue(),'50');
  assert.deepEqual(await pending(),saved);

  const started=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
  t.after(()=>resume.resolve());
  await page.route('**'+original.statusUrl,async route=>{
    const response=await route.fetch();started.resolve();await resume.promise;
    await route.fulfill({response});
  },{times:1});
  await page.locator('[data-open-receipt]').press('Enter');
  await started.promise;
  await page.selectOption('#demo-sample','basket');
  const post=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/api/runs'));
  await page.click('#demo-run');
  const newer=(await (await post).json()).statusUrl+'/report';
  assert.notEqual(newer,current);
  await page.locator('#report-link[href="'+newer+'"]').waitFor();
  const settled=page.waitForResponse(r=>r.url().endsWith(original.statusUrl));
  resume.resolve();await settled;
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  assert.equal(await page.getAttribute('#report-link','href'),newer);
  assert.deepEqual(await pending(),saved);
});

test('R563–564: unsafe admission details must not open a report or discard its original replay key',async t=>{
  const {page,pending,ops,posts}=await desk(t);
  let iteration=0;
  for(const fault of ['url','store','sku','case','reuse','revision','uuid']){
    let called='';
    const count=posts.length;
    await page.route('**/api/runs',async r=>{
      if(r.request().method()!=='POST')return r.continue();
      const response=await r.fetch(),data=await response.json();
      called=data.statusUrl;
      if(fault==='url')data.statusUrl='/api/runs/run-x';
      if(fault==='store')data.storeId='another';
      if(fault==='sku')data.skuId='another';
      if(fault==='case')data.caseId='another';
      if(fault==='revision')data.parentRunId='run-4567';
      if(fault==='reuse')data.reuse='report';
      if(fault==='uuid'){
        data.runId='run-'+('e'.repeat(36));
        data.statusUrl='/api/runs/'+data.runId;
      }
      return r.fulfill({response,json:data});
    });
    await page.click('#demo-run');await page.waitForSelector('#demo-run:enabled');
    assert.ok(called);
    await page.unroute('**/api/runs');
    assert.equal((await pending()).length,1,fault);
    assert.ok(await page.isVisible('#run-error'));
    assert.ok(!await page.isVisible('#report-link'));
    assert.ok(!await page.isVisible('#run-refresh'));
    await page.click('#run-button');
    await page.locator('#report-link[href="'+called+'/report"]').waitFor();
    assert.deepEqual(await pending(),[]);
    assert.deepEqual(posts.slice(count).map(x=>x.path),['/api/runs','/api/runs/receipt']);
    assert.equal((await ops()).counts.accepted,++iteration);
  }
});

test('R563: a corrupt child link leaves a reusable preview and a checkable intention',async t=>{
  const {page,pending,ops,posts}=await desk(t);
  await page.selectOption('#demo-sample','gap');await page.click('#demo-run');
  await page.click('#supplement-form summary');await page.click('#fill-demo');await page.click('#revision-preview');
  await page.route('**/supplements',async r=>{
    const response=await r.fetch(),data=await response.json();
    await r.fulfill({response,json:{...data,statusUrl:'/api/runs/bad-id'}});
  },{times:1});
  await page.click('#revision-confirm');
  await page.waitForSelector('#revision-feedback[data-state="error"]',{timeout:2200});
  assert.equal((await pending()).length,1);
  await page.click('#revision-confirm');await page.waitForSelector('#revision-summary');
  const {counts}=await ops();
  assert.deepEqual([counts.accepted,counts.revisions,counts.replayed],[2,1,0]);
  assert.equal(posts.filter(p=>p.path.endsWith('/supplements')).length,1);
});
