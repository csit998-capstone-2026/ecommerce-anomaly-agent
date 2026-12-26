import assert from 'node:assert/strict';
import {test,before,after,type TestContext} from 'node:test';
import {chromium,type Browser, type Page} from 'playwright-core';
import {start} from './operator-service.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser?.close()});
const header='date,units_sold,store_id,sku_id,comment';
const lines=(store:string,sku:string,qty:number)=>Array.from({length:14},(_,i)=>
  ['2026-02-'+String(i+1).padStart(2,'0'),i<7?100:qty,store,sku,'PRIVATE NOTES'].join(','));
const multi=[header,...lines('shop-A','<b>shared</b>',4),...lines('shop-B','<b>shared</b>',81),
  ...lines('shop-A','sales-only',36)].join('\n');
function upload(page:Page,text=multi){
  return page.setInputFiles('#csv-file',{name:'test.csv',mimeType:'text/csv',buffer:Buffer.from(text)});
}
async function open(t:TestContext,width=1280){
  const {base}=await start(t);
  const page=await browser.newPage({reducedMotion:'reduce',viewport:{width,height:800}});
  const errors:string[]=[];
  page.on('pageerror',err=>errors.push(err.message));
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])});
  page.setDefaultTimeout(5500);
  await page.goto(base+'/#workbench');
  await page.locator('#dataset-file:enabled').waitFor({state:'attached'});
  return {page,base};
}
async function setup(page:Page){
  await page.click('#csv-last14');
  await page.check('#csv-partial');
  for(const [name,value] of Object.entries({'source':'Store daily','source-updated-at':'2026-02-15T02:00','exported-at':'2026-02-15T03:00'})){
    await page.fill('#csv-'+name,value);
  }
}
test('R68/R69: explicit selection isolates same SKU across stores through HTTP and report on mobile',async t=>{
  const {page,base}=await open(t,360);
  const sent:string[]=[];
  page.on('request',request=>{if(request.postData())sent.push(request.postData()!)});
  await upload(page);
  await page.waitForSelector('#csv-scope');
  assert.equal(await page.inputValue('#csv-scope'),'');
  assert.equal(await page.locator('#csv-scope option').count(),4);
  assert.equal(await page.isVisible('#csv-last14'),false);
  assert.deepEqual(sent,[]);
  await page.selectOption('#csv-scope',{index:2});
  await page.locator('#csv-preview').filter({hasText:'shop-B'}).waitFor();
  assert.equal(await page.locator('#csv-preview b').count(),0);
  assert.equal(await page.inputValue('#csv-store-id'),'shop-B');
  assert.equal(await page.inputValue('#csv-sku-id'),'<b>shared</b>');
  assert.equal(await page.isEditable('#csv-sku-id'),false);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await setup(page);
  await page.click('#csv-submit');
  await page.waitForSelector('#run-button:enabled');
  await page.click('#run-button');
  await page.waitForSelector('#report-link');
  const result=await (await fetch(base+await page.getAttribute('#report-link','href'))).json();
  assert.equal(result.diagnosisCase.storeId,'shop-B');
  assert.equal(result.diagnosisCase.skuId,'<b>shared</b>');
  assert.equal(result.salesSummary.anomalyDailyAverage,81);
  assert.ok(sent.length>=2);
  assert.doesNotMatch(sent.join('\n'),/shop-A|PRIVATE NOTES|sales-only/);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage])),/PRIVATE NOTES|sales-only|shop-A/);
});
test('R70: switching scopes while previewing discards authorization, dates and late preflight results',async t=>{
  const {page}=await open(t);
  await upload(page);
  await page.selectOption('#csv-scope',{index:1});
  await setup(page);
  const resume=Promise.withResolvers<void>();
  await page.route('**/api/datasets/validate',async r=>{await resume.promise;await r.continue()},{times:1});
  const sent=page.waitForRequest('**/api/datasets/validate');
  await page.click('#csv-submit');
  await sent;
  await page.selectOption('#csv-scope',{index:3});
  const finished=page.waitForResponse('**/api/datasets/validate');
  resume.resolve();await finished;
  await page.waitForSelector('#csv-submit:enabled');
  assert.equal(await page.isChecked('#csv-partial'),false);
  assert.equal(await page.inputValue('#csv-baseline-start'),'');
  assert.equal(await page.inputValue('#csv-sku-id'),'sales-only');
  assert.equal(await page.isDisabled('#run-button'),true);
  await setup(page);
  await page.click('#csv-submit');
  await page.waitForSelector('#run-button:enabled');
  await upload(page,'date,units_sold\n2026-02-01,3');
  await page.locator('#csv-preview').filter({hasText:'2026-02-01'}).waitFor();
  assert.equal(await page.isVisible('#csv-scope'),false);
  assert.equal(await page.isEditable('#csv-sku-id'),true);
  assert.equal(await page.inputValue('#csv-sku-id'),'');
  assert.equal(await page.inputValue('#csv-anomaly-end'),'');
  assert.equal(await page.isDisabled('#run-button'),true);
});
test('R68: a long local catalog is searchable with a bounded option list and no first-match auto-selection',async t=>{
  const {page}=await open(t,360);
  await upload(page,[header,...Array.from({length:150},(_,i)=>'2026-02-01,1,shop-A,S-'+i+',note')].join('\n'));
  await page.waitForSelector('#csv-scope-filter');
  assert.ok(await page.locator('#csv-scope option').count()<=101);
  await page.fill('#csv-scope-filter','s-149');
  assert.equal(await page.locator('#csv-scope option').count(),2);
  assert.equal(await page.inputValue('#csv-scope'),'');
  await page.selectOption('#csv-scope',{index:1});
  assert.equal(await page.inputValue('#csv-sku-id'),'S-149');
  await page.fill('#csv-scope-filter','impossible');
  assert.equal(await page.inputValue('#csv-scope'),'');
  assert.equal(await page.inputValue('#csv-sku-id'),'');
  await page.locator('#csv-scope-note').filter({hasText:/没有匹配|未匹配/}).waitFor();
});
