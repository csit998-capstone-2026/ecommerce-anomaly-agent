import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {chromium} from 'playwright-core';
import {matchesRun} from '../web/runtime-ui.js';
import {start} from './operator-service.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

function valid(run:any){
  return matchesRun(run.runId,run,run.inputVersion);
}
function reverseFields(x:any):any{
  return Array.isArray(x)?x.map(reverseFields):x&&typeof x==='object'?
    Object.fromEntries(Object.entries(x).reverse().map(([k,v])=>[k,reverseFields(v)])):x;
}

test('R436–437: ranking, scope, evidence, read list and recommendation must agree, JSON field order can differ',async t=>{
  const {call,submit,finished}=await start(t);
  const run=await finished((await submit('diagnosis')).data.statusUrl);assert.ok(valid(run));
  const corruptions:Record<string,(r:any)=>void>={
    winner:r=>r.dashboard.causes.reverse(),weight:r=>r.dashboard.causes[0].score+=0.1,
    stock:r=>r.dashboard.run.queriedMetrics=['price'],count:r=>r.dashboard.run.queryCount++,
    repairs:r=>r.dashboard.run.repairRounds++,recommendation:r=>r.dashboard.run.recommendation='my guess',
    support:r=>r.dashboard.causes[0].supportEvidenceIds=[],explanation:r=>r.dashboard.causes[0].explanation='other',
    declaration:r=>r.dashboard.synthetic=!r.report.synthetic,
    ranking:r=>delete r.report.ranking,
    case:r=>r.report.observations[0].caseId='elsewhere',scope:r=>r.report.observations[0].storeId='elsewhere',
    sku:r=>r.report.observations[0].skuId='elsewhere',date:r=>r.report.observations[0].observedDate='1900-01-01',
    duplicate:r=>r.report.observations.push({...r.report.observations[0]}),
    reference:r=>{for(const o of [r.dashboard,r.report])o.evidence[0].observationIds=['missing']},
    polarity:r=>{for(const o of [r.dashboard,r.report])o.evidence[0].polarity='unknown'},
    budget:r=>{for(const o of [r.dashboard,r.report])o.context.items[0].text='changed'},
    broken:r=>{r.report.ranking[0].supportEvidenceIds=[];r.dashboard.causes[0].supportEvidenceIds=[]},
    repeated:r=>{r.report.ranking[1]=r.report.ranking[0];r.dashboard.causes[1]=r.dashboard.causes[0]},
  };
  for(const [key,modify] of Object.entries(corruptions)){
    const changed=structuredClone(run);modify(changed);
    assert.equal(valid(changed),false,key);
  }
  const keys=structuredClone(run);
  keys.dashboard=reverseFields(keys.dashboard);assert.ok(valid(keys));
  for(const path of ['examples/steady','examples/gap','samples/04','uci-example']){
    const d=await call('/api/datasets/'+path);
    assert.equal(d.status,200);
    const r=await finished((await submit(undefined,d.data)).data.statusUrl);
    assert.ok(valid(r),path);
  }
});
test('R437: empty budgets do not eliminate the obligation to check the complete evidence list',async t=>{
  const {submit,finished}=await start(t,{diagnose:(c,tools,o)=>diagnoseWithTools(c,tools,{...o,contextWindowTokens:15360})});
  const run=await finished((await submit('zero')).data.statusUrl);
  assert.equal(run.report.context.items.length,0);assert.ok(valid(run));
  for(const o of [run.report,run.dashboard])o.evidence[0].observationIds=['foreign'];
  assert.ok(!valid(run));
});

async function open(t:TestContext,sample:string){
  const {base,call}=await start(t);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:352,height:814},reducedMotion:'reduce'});
  p.setDefaultTimeout(6500);
  await p.goto(base+'/#workbench');
  await p.selectOption('#demo-sample',sample);await p.click('#demo-run');
  await p.waitForSelector('#result-overview:visible');
  const download=await p.getAttribute('#result-download','href');
  const path=download!.replace(/\/report$/,'');
  const counters=async()=>{
    const {counts,adapters}=(await call('/api/operations')).data;
    return [counts.accepted,adapters.calls];
  };
  const refresh=async(url:string)=>{
    const reply=p.waitForResponse('**'+url);
    await p.click('#run-refresh');
    await (await reply).finished();
    await p.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  };
  const isolated=async()=>{
    assert.ok(await p.isVisible('#run-error'));assert.match(await p.innerText('#run-error'),/隔离/);
    for(const id of ['result-overview','diagnosis','assistant-linked','report-link','sources','review-panel'])
      assert.ok(await p.isHidden('#'+id),id);
    for(const id of ['report-link','result-download','result-brief'])assert.equal(await p.getAttribute('#'+id,'href'),null);
    assert.ok(await p.isVisible('#run-refresh'));
  };
  return {p,path,call,refresh,counters,isolated};
}
test('R438/443: refreshing a finished run cannot revise the conclusion or return to running on the same identity',async t=>{
  const {p,path,refresh,counters,isolated}=await open(t,'02');
  const before=await counters();
  let attempt=0;
  await p.route('**'+path,async route=>{
    const response=await route.fetch(),data=await response.json();
    if(++attempt===1)data.dashboard.causes.reverse();
    if(attempt===2)data.dashboard.run.recommendation=data.report.recommendation='mismatched outcome';
    if(attempt===3)data.status='running';
    await route.fulfill({response,json:data});
  });
  for(let i=0;i<3;i++){await refresh(path);await isolated()}
  await refresh(path);await p.waitForSelector('#result-overview:visible');
  assert.equal(attempt,4);assert.deepEqual(await counters(),before);
  assert.equal(await p.getAttribute('#result-download','href'),path+'/report');
});

test('R444: two invalid parent versions stay isolated before the correct child arrives',async t=>{
  const {p,path,refresh,call,isolated,counters}=await open(t,'gap');
  await p.click('#supplement-form summary');await p.click('#fill-demo');
  await p.click('#revision-preview');await p.click('#revision-confirm');
  await p.waitForSelector('#result-overview[data-outcome="investigate"]');
  const child=(await p.getAttribute('#result-download','href'))!.replace(/\/report$/,'');
  await p.click('#revision-parent');await p.waitForSelector('#revision-next');
  const before=await counters();assert.equal(before[0],2);
  let attempts=0;
  await p.route('**'+child,async route=>{
    const response=await route.fetch(),data=await response.json();
    if(++attempts<=2)data.report.revision.parentVersion='f'.repeat(64);
    await route.fulfill({response,json:data});
  });
  await p.click('#revision-next');await p.waitForSelector('#run-error:visible');await isolated();
  await refresh(child);await isolated();
  await refresh(child);await p.waitForSelector('#revision-parent:visible');
  assert.equal(attempts,3);assert.equal(await p.getAttribute('#result-download','href'),child+'/report');
  assert.equal((await call(new URL(child).pathname)).data.parentRunId,path.split('/').pop());
  assert.deepEqual(await counters(),before);
});

test('R445–451: an inconsistent first chart, interrupted read and inconsistent source totals lead back to the same task',async t=>{
  const {base,call}=await start(t);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:331,height:821},reducedMotion:'reduce'});
  p.setDefaultTimeout(6000);
  let first='',round=0,posted=0;
  p.on('request',r=>{if(r.method()==='POST'&&r.url()===base+'/api/runs')posted++});
  await p.route(/\/api\/runs\/run-[0-9a-f-]+$/,async route=>{
    if(round===1){round++;return route.abort('failed')}
    const response=await route.fetch(),run=await response.json();
    if(run.status==='completed'){
      if(!first)first=run.runId;
      if(++round===1)run.dashboard.series[0].units_sold=999999;
      if(round===3)run.dashboard.sources[0].records++;
    }
    await route.fulfill({response,json:run});
  });
  await p.goto(base+'/#workbench');
  await p.selectOption('#demo-sample','02');await p.click('#demo-run');
  const check=p.locator('#run-button');
  await p.locator('#run-error').filter({hasText:/隔离/}).waitFor();
  const calls=async()=>(await call('/api/operations')).data.adapters.calls;
  const n=await calls();
  assert.match(await p.innerText('#run-status'),/核对/);
  assert.match(await p.textContent('#assistant-launch-note') as string,/隔离/);
  assert.match(await p.innerText('#demo-feedback'),/刷新/);
  assert.equal(await check.textContent(),'重新核对原任务');
  assert.equal(await p.getAttribute('#result-download','href'),null);
  await check.click();
  await p.locator('#run-error').filter({hasText:/无法刷新/}).waitFor();
  assert.equal(await check.textContent(),'重新核对原任务');
  await check.click();
  await p.locator('#run-error').filter({hasText:/隔离/}).waitFor();
  assert.equal(await p.getAttribute('#result-download','href'),null);
  await check.click();
  await p.waitForSelector('#result-overview:visible');
  assert.equal(new URL((await p.getAttribute('#result-download','href'))!,base).pathname,'/api/runs/'+first+'/report');
  assert.equal(await check.textContent(),'再次诊断');
  assert.equal(round,4);assert.equal(posted,1);assert.equal(await calls(),n);
  assert.doesNotMatch(await p.innerText('#demo-feedback'),/刷新|隔离/);
});

test('R450: an isolated historical task must not relabel the selected input as the same version',async t=>{
  const {p,path,counters}=await open(t,'02');
  await p.selectOption('#demo-sample','steady');await p.click('#demo-run');
  await p.waitForFunction(prev=>{
    const d=document.querySelector('#result-download')?.getAttribute('href');
    return !!d&&!d.includes(prev);
  },path);
  const before=await counters();
  const first=path.split('/').pop()!;
  await p.route('**/api/runs/'+first,async route=>{
    const response=await route.fetch(),data=await response.json();
    data.dashboard.series.reverse();
    await route.fulfill({response,json:data});
  },{times:1});
  await p.click('a[href="#history"]');
  await p.click('[data-run-id="'+first+'"]');await p.waitForSelector('#run-error:visible');
  assert.match(await p.innerText('#run-status'),/核对/);
  assert.equal(await p.innerText('#run-button'),'诊断已选数据');
  await p.click('#run-refresh');await p.waitForSelector('#result-overview:visible');
  assert.equal(await p.innerText('#run-button'),'诊断已选数据');
  assert.equal(await p.getAttribute('#result-download','href'),path+'/report');
  assert.deepEqual(await counters(),before);
});
