import {test,before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,type Browser} from 'playwright-core';
import {start} from './operator-service.ts';
import {versionOf} from '../src/runtime/requests.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser?.close()});
async function open(t:TestContext){
  const service=await start(t);
  const p=await browser.newPage({viewport:{width:360,height:815},reducedMotion:'reduce',acceptDownloads:true});
  p.setDefaultTimeout(6300);
  const errors:string[]=[];
  t.after(async()=>{await p.close();assert.deepEqual(errors,[])});
  p.on('pageerror',e=>errors.push(e.message));
  await p.goto(service.base+'/#workbench');
  await p.waitForSelector('#dataset-file:enabled',{state:'attached'});
  return {...service,p};
}
const asFile=(value:unknown)=>({name:'local.json',mimeType:'application/json',
  buffer:Buffer.isBuffer(value)?value:Buffer.from(typeof value==='string'?value:JSON.stringify(value))});

test('R147/148: neither a report subset nor a nested extension can become a new input or take a replay key',async t=>{
  const {call,finished,submit}=await start(t);
  const example=(await call('/api/datasets/examples/weekday')).data;
  const first=await finished((await submit('first',example)).data.statusUrl);
  assert.ok(first.report.observations.length<example.observations.length);
  const before=(await call('/api/operations')).data;
  const extended=structuredClone(example);
  extended.observations[2].privateField='do-not-echo';
  const other=structuredClone(example);
  other.diagnosisCase.baselineWindow.privateField='do-not-echo';
  for(const [bad,reason] of [[first.report,'report'],[first,'report'],[extended,'extension'],[other,'extension']]){
    for(const path of ['/api/datasets/validate','/api/diagnose-dataset','/api/runs']){
      const res=await call(path,bad,{'Idempotency-Key':'rejected'});
      assert.equal(res.status,400);
      assert.equal(res.data.issue.code,reason);
      assert.doesNotMatch(JSON.stringify(res.data),/do-not-echo|privateField|DEMO-/);
    }
  }
  const after=(await call('/api/operations')).data;
  for(const key of ['counts','direct','adapters'])assert.deepEqual(after[key],before[key]);
  assert.equal((await submit('rejected',example)).status,202);
});

test('R149: reject ambiguous JSON before ingestion in every write path',async t=>{
  const {base,example,call}=await start(t);
  const duplicate=JSON.stringify(example).replace('"metric":','"m\\u0065tric":"hidden","metric":');
  assert.match(duplicate,/hidden/);
  for(const [path,body] of [['/api/runs',duplicate],['/api/diagnose-dataset',duplicate],
      ['/api/datasets/validate',duplicate],['/api/assistant/messages','{"message":"hidden","message":"what"}'],
      ['/api/runs/receipt','{"intentVersion":"hidden","intentVersion":"'+ '0'.repeat(64)+'"}']]){
    const r=await fetch(base+path,{method:'POST',body,headers:{'content-type':'application/json','idempotency-key':'key'}});
    assert.equal(r.status,400,path);
    const reply=await r.json();
    assert.equal(reply.code,'DUPLICATE_FIELD');
    assert.doesNotMatch(JSON.stringify(reply),/hidden|message":"what/);
  }
  assert.equal((await call('/api/operations')).data.counts.accepted,0);
});

test('R147–149: the browser blocks non-input files and unreadable bytes before POST and discards older approval',async t=>{
  const {base,example,p,call}=await open(t);
  const own=(await call('/api/diagnose-dataset',example)).data.report;
  const replies:string[]=[];
  p.on('request',r=>{if(r.method()==='POST')replies.push(r.url())});
  await p.setInputFiles('#dataset-file',asFile(example));
  await p.waitForSelector('#run-button:enabled');
  replies.length=0;
  const bad=structuredClone(example);
  bad.observations[0].sensitiveNote='do-not-echo';
  const invalidBytes=Buffer.concat([Buffer.from('{"provenance":"'),Buffer.from([255]),Buffer.from('"}')]);
  for(const [data,why] of [[own,/诊断报告.*输入/],[bad,/第 1 条.*未声明/],
    ['{"sku_id":1,"sku_id":2}',/重复/],[invalidBytes,/UTF-8/]] as const){
    await p.setInputFiles('#dataset-file',asFile(data));
    await p.locator('#import-status').filter({hasText:why}).waitFor();
    assert.equal(await p.isDisabled('#run-button'),true);
    assert.equal(await p.isVisible('#save-input'),false);
    assert.doesNotMatch(await p.innerText('#import-status'),/do-not-echo|sensitiveNote/);
  }
  await p.setInputFiles('#csv-file',{name:'bad.csv',mimeType:'text/csv',
    buffer:Buffer.concat([Buffer.from('date,units_sold,store_id\n2026-02-01,7,'),Buffer.from([255])])});
  await p.locator('#csv-preview').filter({hasText:/UTF-8/}).waitFor();
  assert.deepEqual(replies,[]);
  assert.equal((await fetch(base+'/src/runtime/run-store.ts')).status,404);
});

test('R150/151: carry only the selected, preflighted CSV group between two independent services',async t=>{
  const {p,call}=await open(t),other=await start(t);
  const rows=['date,units_sold,store_id,sku_id,comment'];
  for(const store of ['甲店','Other'])for(let i=1;i<=14;i++){
    rows.push(['2026-02-'+String(i).padStart(2,'0'),i<=7?100:43,store,'00ABC','secret-note'].join(','));
  }
  await p.setInputFiles('#csv-file',{name:'all.csv',mimeType:'text/csv',buffer:Buffer.from(rows.join('\n'))});
  await p.locator('#csv-scope').waitFor();
  const choice=await p.locator('#csv-scope option').filter({hasText:'甲店'}).getAttribute('value');
  await p.selectOption('#csv-scope',choice!);
  await p.click('#csv-last14');await p.check('#csv-partial');
  for(const [name,value] of Object.entries({'source':'店铺日报','source-updated-at':'2026-02-15T02:00','exported-at':'2026-02-15T03:00'}))
    await p.fill('#csv-'+name,value);
  await p.click('#csv-submit');
  await p.waitForSelector('#run-button:enabled');
  const n=await call('/api/operations');
  const pending=p.waitForEvent('download');await p.click('#save-input');
  const file=await pending;
  const bytes=await readFile((await file.path())!);
  const data=JSON.parse(bytes.toString());
  const version=versionOf(data);
  assert.equal(file.suggestedFilename(),'diagnosis-input-'+version.slice(0,12)+'.json');
  assert.doesNotMatch(bytes.toString(),/Other|secret-note|runId|inputVersion|ranking/);
  assert.equal(data.diagnosisCase.storeId,'甲店');
  assert.equal(data.diagnosisCase.skuId,'00ABC');
  assert.equal((await call('/api/operations')).data.counts.accepted,n.data.counts.accepted);
  const run=async()=>{
    await p.click('#run-button');await p.waitForSelector('#result-download[href]');
    const url=new URL(await p.getAttribute('#result-download','href')!,p.url());
    return (await fetch(url)).json();
  };
  const first=await run();
  assert.equal(first.inputVersion,version);
  await p.goto(other.base+'/#workbench');
  await p.setInputFiles('#dataset-file',asFile(bytes));await p.waitForSelector('#run-button:enabled');
  const second=await run();
  assert.equal(first.inputVersion,second.inputVersion);
  assert.notEqual(first.runId,second.runId);
  assert.deepEqual(first.queriedMetrics,second.queriedMetrics);
  assert.deepEqual(first.verification,second.verification);
  assert.equal(first.outcome,second.outcome);
  assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
  assert.equal((await other.call('/api/runs/'+first.runId)).status,404);
});

test('R150: a pending local save cannot outlive its selection, and a different history view does not change the saved subject',async t=>{
  const {p,example,submit,finished}=await open(t);
  const other=await finished((await submit('historic')).data.statusUrl);
  await p.setInputFiles('#dataset-file',asFile(example));
  await p.waitForSelector('#save-input');
  let downloads=0;
  p.on('download',()=>downloads++);
  await p.evaluate(()=>{
    const real=crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest=async(...args)=>{
      crypto.subtle.digest=real;
      await new Promise<void>(resolve=>{(window as any).releaseSave=resolve});
      return real(...args);
    };
  });
  await p.click('#save-input');
  await p.waitForFunction(()=>!!(window as any).releaseSave);
  await p.setInputFiles('#dataset-file','data/mock-v1/files/examples/sample-01.json');
  await p.locator('#submit-scope').filter({hasText:'p-a59d75a6'}).waitFor();
  await p.evaluate(()=>(window as any).releaseSave());
  await p.click('#history-refresh');
  await p.click('#run-history [data-run-id="'+other.runId+'"]');
  await p.waitForSelector('#report-link');
  await p.locator('#submit-scope').filter({hasText:'历史'}).waitFor();
  assert.equal(downloads,0);
  const next=p.waitForEvent('download');
  await p.click('#save-input');
  const saved=JSON.parse(await readFile((await (await next).path())!,'utf8'));
  assert.equal(saved.diagnosisCase.skuId,'p-a59d75a6');
  assert.equal(await p.innerText('#scope-sku'),other.skuId);
  assert.equal(downloads,1);
});
