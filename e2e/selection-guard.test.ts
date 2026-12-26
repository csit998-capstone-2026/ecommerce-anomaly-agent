import assert from 'node:assert/strict';
import {test,before,after,type TestContext} from 'node:test';
import {chromium,type Browser,type Page} from 'playwright-core';
import {start} from './operator-service.ts';
let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser?.close()});
const json='data/mock-v1/files/examples/sample-01.json';
const csv={name:'local.csv',mimeType:'text/csv',buffer:Buffer.from('date,units_sold\n2026-01-15,10')};
async function open(t:TestContext){
  const server=await start(t),page=await browser.newPage({reducedMotion:'reduce'});
  const errors:string[]=[],launches:string[]=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/api/runs'))launches.push(r.postData()!)});
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])});
  page.setDefaultTimeout(5500);
  await page.goto(server.base+'/#workbench');
  await page.locator('#dataset-file:enabled').waitFor({state:'attached'});
  return {...server,page,launches};
}
const rejected=async(page:Page)=>{
  assert.equal(await page.isDisabled('#run-button'),true);
  assert.equal(await page.isDisabled('#validate-button'),true);
  assert.equal(await page.isVisible('#submit-scope'),false);
  assert.equal(await page.locator('#validation-metrics tr').count(),0);
};
test('R71: a new CSV draft and malformed replacement JSON both invalidate prior submission',async t=>{
  const {page,launches}=await open(t);
  await page.setInputFiles('#dataset-file',json);
  await page.waitForSelector('#run-button:enabled');
  await page.setInputFiles('#csv-file',csv);
  await page.locator('#csv-preview').filter({hasText:'2026-01-15'}).waitFor();
  await rejected(page);
  await page.setInputFiles('#dataset-file',json);
  await page.waitForSelector('#run-button:enabled');
  await page.setInputFiles('#dataset-file',{name:'bad.json',mimeType:'application/json',buffer:Buffer.from('{')});
  await page.locator('#import-status').filter({hasText:/无效/}).waitFor();
  await rejected(page);
  assert.deepEqual(launches,[]);
});
test('R72: a newly selected CSV wins while JSON is being read, including a late parse error',async t=>{
  const {page}=await open(t);
  await page.evaluate(()=>{
    const real=File.prototype.text;
    File.prototype.text=async function(){
      if(this.name.endsWith('.json'))await new Promise(resolve=>{(window as any).releaseJson=resolve;});
      return real.call(this);
    };
  });
  for(const data of [json,{name:'bad.json',mimeType:'application/json',buffer:Buffer.from('{')}]){
    await page.evaluate(()=>{delete (window as any).releaseJson});
    await page.setInputFiles('#dataset-file',data);
    await page.waitForFunction(()=>!!(window as any).releaseJson);
    await page.setInputFiles('#csv-file',csv);
    await page.evaluate(()=>(window as any).releaseJson());
    await page.locator('#dataset-file:enabled').waitFor({state:'attached'});
    await rejected(page);
    assert.doesNotMatch(await page.innerText('#import-status'),/无效|sample-01/);
  }
});
test('R72: a late competing demo cannot start after a JSON failure or a new CSV entry',async t=>{
  const {page,launches}=await open(t);
  const resume=Promise.withResolvers<void>();
  await page.route('**/api/datasets/samples/02',async r=>{await resume.promise;await r.continue()},{times:1});
  const request=page.waitForRequest('**/api/datasets/samples/02');
  await page.selectOption('#demo-sample','02');
  await page.click('#demo-run');await request;
  await page.setInputFiles('#dataset-file',{name:'bad.json',mimeType:'application/json',buffer:Buffer.from('{')});
  await page.locator('#import-status').filter({hasText:/无效/}).waitFor();
  resume.resolve();
  await page.waitForSelector('#demo-run:enabled');
  await rejected(page);
  assert.equal(launches.length,0);
  assert.doesNotMatch(await page.innerText('#demo-feedback'),/正在/);
});
test('R73: a different historical view labels the next submission and the launch actually uses that selection',async t=>{
  const {page,submit,finished,launches}=await open(t);
  await page.selectOption('#demo-sample','02');await page.click('#demo-run');
  await page.waitForSelector('#report-link');
  const task=await finished((await submit('another')).data.statusUrl);
  const preview=page.waitForResponse('**/api/datasets/validate');
  await page.setInputFiles('#dataset-file',json);
  const snapshot=await (await preview).json();
  await page.waitForSelector('#run-button:enabled');
  await page.click('#history-refresh');
  await page.click('#run-history [data-run-id="'+task.runId+'"]');
  await page.waitForSelector('#report-link');
  const text=await page.innerText('#submit-scope');
  for(const s of ['p-a59d75a6','s-aba385',snapshot.inputVersion.slice(0,10),'2025-11-16','2025-12-06','历史'])assert.ok(text.includes(s),s);
  assert.ok(!text.includes(task.skuId));
  assert.equal(await page.innerText('#scope-sku'),task.skuId);
  await page.click('#run-button');await page.waitForSelector('#report-link');
  assert.equal(JSON.parse(launches.at(-1)!).diagnosisCase.skuId,'p-a59d75a6');
  assert.equal(await page.innerText('#scope-sku'),'p-a59d75a6');
});
test('R74: valid-looking mismatched preflights cannot enable launch or auto-run',async t=>{
  const {page,launches}=await open(t);
  for(const field of ['scope','inputVersion','observationCount']){
    await page.route('**/api/datasets/validate',async r=>{
      const res=await r.fetch(),data=await res.json();
      data[field]=field==='scope'?{...data.scope,skuId:'other'}:field==='inputVersion'?'7'.repeat(64):0;
      await r.fulfill({json:data});
    },{times:1});
    await page.click('#demo-run');
    await page.waitForSelector('#demo-run:enabled');
    assert.equal(await page.isDisabled('#run-button'),true);
    assert.equal(await page.isVisible('#submit-scope'),false);
    assert.match(await page.innerText('#validation-summary'),/不一致|不匹配/);
    assert.deepEqual(launches,[]);
  }
  await page.click('#validate-button');
  await page.waitForSelector('#run-button:enabled');
  assert.ok(await page.isVisible('#submit-scope'));
});
