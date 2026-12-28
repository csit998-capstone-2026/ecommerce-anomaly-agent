import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';

test('R190/191: a phone can trace filtered counterevidence down to raw IDs, with no extra request or diagnosis',async t=>{
  const {base,call}=await start(t);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce',viewport:{width:332,height:760}});
  page.setDefaultTimeout(6000);
  await page.goto(base+'/#assistant');
  await page.click('#assistant-demo');
  await page.click('#assistant-compare');
  const reply=page.locator('.assistant-message.is-assistant').last();
  await reply.locator('a').filter({hasText:'ev-stockout-2'}).click();
  const panel=page.locator('#evidence-list details[open]').filter({hasText:'ev-stockout-2'});
  await panel.waitFor();
  const run=page.url().match(/run-[0-9a-f-]{36}/)![0];
  const report=(await call('/api/runs/'+run+'/report')).data;
  const item=report.evidence.find(e=>e.evidenceId==='ev-stockout-2');
  const linked=item.observationIds.map(id=>report.observations.find(o=>o.observationId===id));
  const target=linked.find(r=>r.observedDate>=report.diagnosisCase.anomalyWindow.start);
  assert.ok(target);
  const reads:string[]=[];
  await panel.locator('tbody tr').first().waitFor();
  assert.equal(await panel.locator('select').count(),3);
  assert.ok((await panel.locator('summary').boundingBox())!.y>=118);
  assert.ok((await panel.locator('tbody tr').first().boundingBox())!.height<60);
  assert.match(await panel.innerText(),/横向滚动/);
  page.on('request',request=>reads.push(request.url()));
  await panel.getByLabel('比较时段').selectOption('anomaly');
  await panel.getByLabel('经营指标').selectOption(target.metric);
  await panel.getByLabel('经营日期').selectOption(target.observedDate);
  const ids=()=>panel.locator('tbody tr td:nth-child(6)').allTextContents();
  assert.deepEqual(await ids(),linked.filter(r=>r.observedDate===target.observedDate&&r.metric===target.metric).map(r=>r.observationId));
  assert.ok(await panel.locator('tbody tr td:nth-child(8)').count());
  await panel.getByLabel('比较时段').selectOption('baseline');
  assert.deepEqual(await ids(),[]);
  assert.match(await panel.innerText(),/没有匹配/);
  const reset=panel.getByRole('button',{name:'清除筛选'});
  await reset.press('Enter');
  assert.deepEqual(await ids(),item.observationIds);
  assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
  assert.deepEqual(reads,[]);
  assert.match(page.url(),new RegExp(run+'/ev-stockout-2'));
});
test('R190: expose only the intended evidence module through the local web application',async t=>{
  const {base}=await start(t);
  const response=await fetch(base+'/evidence-reader.js');
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type')||'',/javascript/);
  for(const path of ['/web/evidence-reader.js','/evidence-reader.ts','/evidence-reader.js.map']){
    assert.equal((await fetch(base+path)).status,404);
  }
});
