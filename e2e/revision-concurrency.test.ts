import {after,before,test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,type Page,type Browser} from 'playwright-core';
import {start} from './operator-service.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {matchesRun} from '../web/runtime-ui.js';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(()=>browser?.close());
const value=(day=4)=>'input[data-day="2024-11-0'+day+'"][data-metric="price"]';
const history=(id:string)=>'#run-history [data-run-id="'+id+'"]';

async function fixture(t:TestContext,options:Parameters<typeof start>[1]={},multiple=false){
  const service=await start(t,options);
  const gap=multiple?JSON.parse(await readFile('examples/two-price-gaps.json','utf8')):
    (await service.call('/api/datasets/examples/gap')).data;
  const run=await service.finished((await service.submit('origin',gap)).data.statusUrl);
  assert.equal(run.status,'completed');
  const context=await browser.newContext({viewport:{width:338,height:865},timezoneId:'UTC',reducedMotion:'reduce'});
  const errors:string[]=[];
  const bodies:string[]=[];
  t.after(async()=>{await context.close();assert.deepEqual(errors,[])});
  const page=async()=>{
    const p=await context.newPage();
    p.setDefaultTimeout(7000);
    p.on('pageerror',e=>errors.push(e.message));
    p.on('request',r=>{if(r.method()==='POST')bodies.push(r.postData()??'')});
    await p.goto(service.base+'/#workbench');
    await p.click(history(run.runId));
    await p.locator('#supplement-form').waitFor();
    await p.click('#supplement-form summary');
    return p;
  };
  return {...service,page,context,gap,run,bodies};
}
async function fill(p:Page,source:string,number:string){
  await p.fill(value(),number);
  await p.fill('#supplement-source',source);
  await p.fill('#supplement-updated','2024-11-26T00:00');
  await p.fill('#supplement-fetched','2024-11-26T12:00');
}
async function submit(p:Page){
  await p.click('#revision-preview');await p.click('#revision-confirm');
}
for(const status of ['failed','cancelled']){
  test('R330–332: restore an acknowledged but '+status+' child, and only clean up on successful re-preview',async t=>{
    let calls=0;
    const gate=Promise.withResolvers<void>();
    t.after(()=>gate.resolve());
    const {page,call,run}=await fixture(t,{diagnose:async(...args)=>{
      if(++calls===2){
        if(status==='failed')throw Error('intentional');
        await gate.promise;
      }
      return diagnoseWithTools(...args);
    }});
    const p=await page();
    await fill(p,'local queue draft','0');
    await submit(p);
    if(status==='cancelled'){await p.click('#run-cancel');gate.resolve()}
    await p.locator('#revision-recover').waitFor();
    assert.equal((await call('/api/runs')).data.runs[0].status,status);
    await p.click('#revision-recover');
    await p.waitForSelector('#supplement-form[open]');
    assert.equal(await p.inputValue(value()),'0');
    assert.equal(await p.inputValue('#supplement-source'),'local queue draft');
    assert.ok(!await p.isVisible('#revision-confirm'));
    await submit(p);
    await p.locator('#revision-summary').waitFor();
    const list=(await call('/api/runs')).data.runs;
    assert.equal(list.length,3);
    assert.equal(list[0].status,'completed');
    assert.equal(list[0].parentRunId,run.runId);
    const job=(await call('/api/runs/'+list[0].runId)).data;
    assert.ok(matchesRun(job.runId,job,job.inputVersion));
    for(const corrupted of [{revisionNumber:3},{parentRunId:job.runId},{report:{...job.report,revision:null}},
      {report:{...job.report,revision:{...job.report.revision,parentVersion:'bad'}}}]){
      assert.ok(!matchesRun(job.runId,{...job,...corrupted},job.inputVersion));
    }
    const rev=job.report.revision,position=rev.changes[0];
    for(const additional of [{previous:null},{previous:{...rev.previous,outcome:'unrecognized'}},{changes:[null]},
      {changes:[{...position,metric:'invented'}]},{changes:[{...position,observedDate:'2025-02-30'}]},
      {changes:[{...position,observedDate:'2025-01-01'}]},{changes:[position,position]}]){
      const changed={...job,report:{...job.report,revision:{...rev,...additional}}};
      assert.equal(matchesRun(job.runId,changed,job.inputVersion),false,JSON.stringify(additional));
    }
    await p.click('#revision-parent');
    await p.waitForSelector('#revision-next');
    assert.ok(!await p.isVisible('#held-draft'));
    assert.ok(!await p.isVisible('#revision-recover'));
  });
}

test('R333–336: two windows compete, the second keeps its private work and only carries still-open gaps',async t=>{
  const {page,run,call,bodies,base}=await fixture(t,{},true);
  const a=await page(),b=await page();
  const source='first-tab-'+('长'.repeat(90));
  await fill(a,source,'789');
  await a.fill(value(5),'0');
  await fill(b,'second-tab','415');
  await submit(b);
  await b.waitForSelector('#revision-summary');
  await a.waitForSelector('#revision-next');
  assert.ok(await a.isHidden('#revision-confirm'));
  assert.equal(await a.getAttribute('#result-download','href'),base+'/api/runs/'+run.runId+'/report');
  await a.click('#held-draft summary');
  assert.match(await a.innerText('#held-draft'),/789/);
  assert.match(await a.innerText('#held-draft'),/first-tab-/);
  assert.ok(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await a.click('#held-clear');await a.click('#held-undo');
  await a.click('#revision-next');
  await a.waitForSelector('#compare-draft');
  assert.match(await a.innerText('#compare-draft'),/已补查/);
  assert.match(await a.innerText('#compare-draft'),/仍可填/);
  assert.ok(await b.isHidden('#compare-draft'));
  assert.ok(!await a.isVisible('#revision-confirm'));
  await a.click('#carry-draft');
  assert.equal(await a.inputValue(value(5)),'0');
  assert.equal(await a.inputValue('#supplement-source'),source);
  assert.equal(await a.inputValue('#supplement-updated'),'2024-11-26T00:00');
  assert.equal(await a.locator(value()).count(),0);
  assert.ok(!await a.isVisible('#revision-confirm'));
  assert.ok(!bodies.some(body=>body.includes('first-tab-')));
  assert.doesNotMatch(await a.evaluate(()=>JSON.stringify([localStorage,sessionStorage])),/first-tab-|second-tab/);
  assert.equal((await call('/api/runs')).data.count,2);
  await a.fill(value(5),'621');
  await a.click('#revision-parent');await a.click('#revision-next');
  await a.waitForSelector('#compare-draft');
  assert.ok(!await a.isVisible('#carry-draft')||await a.isDisabled('#carry-draft'));
  assert.equal(await a.inputValue(value(5)),'621');
  await submit(a);
  await a.waitForSelector('#revision-summary strong:text("补查复核 2")');
  const all=(await call('/api/runs')).data.runs;
  assert.equal(all.length,3);
  assert.equal(all[0].parentRunId,all[1].runId);
  assert.equal(all[1].parentRunId,run.runId);
  assert.ok(bodies.filter(body=>body.includes('first-tab-')).every(body=>!body.includes('789')));
});

test('R334/R337: no cross-window channel, a competing confirmation returns 409 and recovers the other result',async t=>{
  const {page,context,call,bodies}=await fixture(t);
  await context.addInitScript(()=>{Object.defineProperty(window,'BroadcastChannel',{value:undefined})});
  const a=await page(),b=await page();
  await fill(a,'only kept here','399');
  await a.click('#revision-preview');
  await a.waitForSelector('#revision-confirm');
  await fill(b,'second-tab','415');
  await submit(b);await b.waitForSelector('#revision-summary');
  await a.click('#revision-confirm');
  await a.waitForSelector('#revision-next');
  await a.click('#held-draft summary');
  assert.match(await a.innerText('#held-draft'),/399/);
  assert.equal((await call('/api/runs')).data.count,2);
  assert.equal(bodies.filter(x=>x.includes('only kept here')).length,2);
  await a.click('#revision-next');
  await a.waitForSelector('#compare-draft');
  assert.match(await a.innerText('#compare-draft'),/已补查/);
  assert.equal(await a.locator('#carry-draft').count(),0);
});

test('R334: changing tasks while the version check is in flight or receiving a mismatched version cannot replace the report',async t=>{
  const {page,run,submit,gap,finished,call,base}=await fixture(t);
  const other=await finished((await submit('different',gap)).data.statusUrl);
  const p=await page();
  await fill(p,'keep here','399');
  const release=Promise.withResolvers<void>(),began=Promise.withResolvers<void>(),returned=Promise.withResolvers<void>();
  t.after(()=>release.resolve());
  await p.route('**/api/runs/'+run.runId,async route=>{
    const response=await route.fetch();began.resolve();await release.promise;
    await route.fulfill({response,json:{...await response.json(),successorRunId:other.runId}});
    returned.resolve();
  },{times:1});
  await p.click('#revision-check');await began.promise;
  await p.click(history(other.runId));
  await p.waitForSelector('#result-download[href="'+base+'/api/runs/'+other.runId+'/report"]');
  release.resolve();await returned.promise;
  await p.click('#supplement-form summary');
  await fill(p,'second private','777');
  await p.route('**/api/runs/'+other.runId,async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),inputVersion:'0'.repeat(64),successorRunId:run.runId}});
  },{times:1});
  await p.click('#revision-check');
  await p.waitForSelector('#revision-sync:text("不一致")');
  assert.ok(!await p.isVisible('#revision-next'));
  assert.equal(await p.inputValue(value()),'777');
  assert.equal((await call('/api/runs')).data.count,2);
});

test('R330/R334: delayed acceptance from a previous panel cannot delete the edited copy',async t=>{
  const {page,run}=await fixture(t);
  const p=await page();
  const release=Promise.withResolvers<void>(),began=Promise.withResolvers<void>(),returned=Promise.withResolvers<void>();
  t.after(()=>release.resolve());
  await p.route('**/supplements',async route=>{
    began.resolve();await release.promise;
    const response=await route.fetch();await route.fulfill({response});returned.resolve();
  },{times:1});
  await fill(p,'earlier generation','399');
  await submit(p);await began.promise;
  await p.click(history(run.runId));
  await p.waitForSelector('#revision-draft:text("恢复")');
  await p.fill(value(),'501');
  release.resolve();await returned.promise;
  await p.click('#revision-check');
  await p.waitForSelector('#revision-next');
  await p.click('#held-draft summary');
  assert.match(await p.innerText('#held-draft'),/501/);
  await p.click('#revision-next');await p.waitForSelector('#compare-draft');
  assert.match(await p.innerText('#compare-draft'),/501/);
});

test('R333–334: cross-tab notifications are data-free, coalesced reads, and cannot navigate to an unrelated run',async t=>{
  const {page,call,run,submit,gap,finished,bodies}=await fixture(t);
  const other=await finished((await submit('other',gap)).data.statusUrl);
  const p=await page();
  await fill(p,'private-source','177');
  const released=Promise.withResolvers<void>(),began=Promise.withResolvers<void>(),done=Promise.withResolvers<void>();
  t.after(()=>released.resolve());
  let fetches=0;
  await p.route('**/api/runs/'+run.runId,async route=>{
    const response=await route.fetch();
    fetches++;
    if(fetches===1){began.resolve();await released.promise}
    await route.fulfill({response});if(fetches===2)done.resolve();
  });
  const announce=async(n:number)=>{
    await p.evaluate(n=>{
      const channel=new BroadcastChannel('commerce-diagnosis-review-v1');
      for(let i=0;i<n;i++)channel.postMessage('review-changed');
      channel.close();
    },n);
  };
  await p.click('#revision-check');await began.promise;
  await announce(20);
  await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  released.resolve();
  await Promise.race([done.promise,p.waitForTimeout(4000)]);
  assert.equal(fetches,2);
  assert.equal(await p.inputValue('#supplement-source'),'private-source');
  assert.deepEqual(bodies,[]);
  await p.unroute('**/api/runs/'+run.runId);
  await p.route('**/api/runs/'+run.runId,async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),successorRunId:other.runId}});
  },{times:1});
  await p.click('#revision-check');
  await p.click('#revision-next');await p.waitForSelector('#run-error');
  assert.match(await p.innerText('#run-error'),/不一致/);
  assert.ok(await p.isHidden('#result-overview'));
  assert.equal((await call('/api/runs')).data.count,2);
  assert.equal(fetches,2);
});

test('R333/R340: pending edits survive another tab cancelling its new revision, without background posts',async t=>{
  let count=0;
  const release=Promise.withResolvers<void>();t.after(()=>release.resolve());
  const {page,run,call,bodies}=await fixture(t,{diagnose:async(...args)=>{
    if(++count===2)await release.promise;
    return diagnoseWithTools(...args);
  }});
  const a=await page(),b=await page();
  await a.evaluate(()=>{
    const observer=new BroadcastChannel('commerce-diagnosis-review-v1');
    const data:unknown[]=[];
    observer.onmessage=e=>data.push(e.data);
    Object.assign(window,{receivedChanges:data,observer});
  });
  await fill(a,'only-tab-A','0');await fill(b,'only-tab-B','415');
  await a.focus(value());
  await submit(b);
  await a.waitForSelector('#revision-next');
  assert.equal(await a.evaluate(()=>document.activeElement?.id),'revision-next');
  await b.click('#run-cancel');release.resolve();
  await b.waitForSelector('#revision-recover');
  await a.waitForSelector('#supplement-form[open]');
  const messages=await a.evaluate(()=>(window as any).receivedChanges);
  assert.ok(messages.length>=2&&messages.every((x:unknown)=>x==='review-changed'));
  assert.equal(await a.inputValue(value()),'0');
  assert.equal(await a.inputValue('#supplement-source'),'only-tab-A');
  assert.ok(await a.isHidden('#revision-confirm'));
  assert.ok(!bodies.some(x=>x.includes('only-tab-A')));
  assert.equal((await call('/api/runs/'+run.runId)).data.successorRunId,undefined);
});
