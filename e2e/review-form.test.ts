import {test} from 'node:test';
import {chromium,type Page} from 'playwright-core';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {makeStudy,prepareForm,pairAnswers,resolveLabels} from '../scripts/reviews/protocol.ts';
import {scoreStudy} from '../scripts/reviews/score.ts';
import {renderReview,renderSummary} from '../scripts/reviews/render.ts';

const load=(n:string)=>JSON.parse(readFileSync('data/rehearsal/'+n+'.json','utf8'));
const study=makeStudy([load('gap'),load('steady')],'4'.repeat(64),'practice');
async function download(p:Page,id:string){
  const pending=p.waitForEvent('download');
  await p.click(id);
  const output=await pending;
  assert.match(output.suggestedFilename(),/^review-[ABC]-[a-f0-9]+-(draft|final)\.json$/);
  return JSON.parse(await readFile(await output.path(),'utf8'));
}
const upload=(p:Page,value:any)=>p.setInputFiles('#restore',
  {name:'local.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});

test('R305–308/R316: disconnected independent reviewers resume their own work, deliberate only on conflicts and score',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'review exercise '));t.after(()=>rm(dir,{recursive:true,force:true}));
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:1260,height:860},acceptDownloads:true});
  p.setDefaultTimeout(4000);
  await p.context().setOffline(true);
  const errors:string[]=[],external:string[]=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{if(!r.url().startsWith('file:'))external.push(r.url())});
  async function open(role:string,html:string){
    const path=join(dir,role+'.html');await writeFile(path,html);
    await p.goto(pathToFileURL(path).href);
    assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
    assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0);
    assert.match(await p.innerText('body'),/合成练习/);
  }
  async function complete(name:'normal'|'uncertain'|'single'){
    await p.check('input[name="choice"][value="'+name+'"]');
    if(name==='single')await p.check('input[name="cause"][value="conversion_decline"]');
    if(name!=='uncertain')await p.locator('button[data-state="ok"]').first().press('Enter');
  }
  await open('A',renderReview(prepareForm(study,'A')));
  assert.equal(await p.locator('input:checked').count(),0);
  assert.equal(await p.isEnabled('#finish'),false);
  await p.selectOption('#jump','c001');
  assert.match(await p.innerText('#arithmetic'),/日均件数[\s\S]*支付订单[\s\S]*每单件数/);
  await p.click('#period-start');
  assert.ok(await p.locator('.ledger .scroll').evaluate(e=>e.scrollTop)>0);
  await p.click('#baseline-start');
  assert.equal(await p.locator('.ledger .scroll').evaluate(e=>e.scrollTop),0);
  await complete('uncertain');
  await p.click('aside summary');
  await p.check('[name="metric"][value="price"]');
  const draft=await download(p,'#draft');
  assert.equal(draft.final,false);
  await p.reload();
  assert.equal(await p.locator('input:checked').count(),0);
  await upload(p,draft);
  await p.locator('#note').filter({hasText:'已恢复'}).waitFor();
  await p.selectOption('#jump','c001');
  assert.equal(await p.isChecked('[name="metric"][value="price"]'),true);
  await p.click('#remaining');
  assert.equal(await p.inputValue('#jump'),'c002');
  await complete('normal');
  const first=await download(p,'#finish');
  await p.setViewportSize({width:320,height:720});
  await open('B',renderReview(prepareForm(study,'B')));
  await upload(p,draft);
  await p.locator('#note').filter({hasText:'同一问卷'}).waitFor();
  assert.equal(await p.locator('input:checked').count(),0);
  await p.selectOption('#jump','c001');
  await complete('single');
  await p.check('[name="cause"][value="stockout"]');
  assert.equal(await p.isChecked('[name="cause"][value="conversion_decline"]'),false);
  assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
  await p.selectOption('#jump','c002');await complete('normal');
  const second=await download(p,'#finish');
  const pair=pairAnswers(study,first,second);
  assert.deepEqual(pair.disputes,['c001']);
  await open('C',renderReview(prepareForm(study,'C',pair)));
  assert.equal(await p.locator('#jump option').count(),1);
  assert.equal(await p.locator('input:checked').count(),0);
  await complete('uncertain');
  const third=await download(p,'#finish');
  const labels=resolveLabels(study,pair,third);
  const score=await scoreStudy(study,labels);
  await open('results',renderSummary(score,pair.stats));
  assert.match(await p.innerText('main'),/1\s*\/\s*2/);
  assert.match(await p.innerText('main'),/独立性.*未核实/);
  assert.match(await p.innerText('main'),/M4[\s\S]+M5/);
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
});

test('R305: a missing date, conflicting readings, stale stock, zero and an unreported value remain distinct',async t=>{
  const d=load('gap');
  const candidates=d.observations.filter((o:any)=>o.metric==='stock_on_hand'&&o.status==='ok');
  candidates[0].value=0;
  candidates[1].sourceUpdatedAt='2020-01-01T00:00:00Z';
  candidates[2].status='missing';candidates[2].value=null;
  d.observations.push({...candidates[3],value:88.0,source:'Private source',observationId:'side'});
  candidates[3].value=5;
  d.observations=d.observations.filter((o:any)=>o.observedDate!==candidates[4].observedDate);
  const form=prepareForm(makeStudy([d],'f'.repeat(64),'practice'),'A');
  const html=renderReview(form);
  assert.doesNotMatch(html,/Private source|<iframe|http:\/\/|https:\/\//);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage();
  await p.setContent(html);
  for(const value of ['缺报','冲突','过期','缺值'])assert.ok((await p.innerText('tbody')).includes(value),value);
  assert.ok((await p.innerText('tbody')).match(/\b0\b/));
  assert.equal(await p.isEnabled('#finish'),false);
  await p.check('[name="choice"][value="single"]');
  await p.check('[name="cause"][value="traffic_decline"]');
  await p.locator('[data-state="stale"]').first().click();
  assert.equal(await p.isEnabled('#finish'),false);
  await p.locator('[data-state="ok"]').first().click();
  assert.equal(await p.isEnabled('#finish'),true);
});
