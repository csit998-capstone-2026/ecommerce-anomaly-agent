import {test,before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Browser} from 'playwright-core';
import {start} from './operator-service.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser?.close()});
async function pageFor(t:TestContext,base:string,width=360,height=790){
  const p=await browser.newPage({viewport:{width,height},reducedMotion:'reduce'});
  t.after(()=>p.close());p.setDefaultTimeout(6200);
  await p.goto(base+'/#workbench');
  await p.waitForSelector('#demo-sample:enabled');
  return p;
}
const stable=async(p:Awaited<ReturnType<typeof pageFor>>)=>p.evaluate(()=>new Promise(resolve=>
  requestAnimationFrame(()=>requestAnimationFrame(resolve))));
test('R121–123: a small screen shows the subject, dates with years, movement and business outcome before controls',async t=>{
  const {base}=await start(t);
  const p=await pageFor(t,base);
  await p.selectOption('#demo-sample','weekday');await p.click('#demo-run');
  await p.waitForSelector('#weekday-warning');
  assert.match(await p.innerText('#sensitivity summary'),/单日.*星期/);
  assert.match(await p.innerText('#weekday-warning'),/4 种.*未达到|四种.*未达到/);
  assert.match(await p.innerText('#scope-baseline'),/2026/);
  assert.match(await p.innerText('#scope-anomaly'),/2026/);
  for(const [width,height] of [[360,790],[320,710],[390,844],[650,818],[840,870],[1120,760],[1440,810]]){
    await p.setViewportSize({width,height});
    await p.locator('#result-overview').evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
    await stable(p);
    const layout=await p.evaluate(()=>{
      const bounds=(s:string)=>document.querySelector(s)!.getBoundingClientRect();
      const cards=[...document.querySelectorAll('#kpi-grid .kpi-card')];
      return {start:bounds('#scope-sku').top,end:Math.max(...cards.slice(0,2).map(c=>c.getBoundingClientRect().bottom)),
        controls:bounds('#review-panel').top,labels:bounds('#result-ask').top,shortcuts:bounds('#result-brief').top,
        buttonHeights:[...document.querySelectorAll('.report-shortcuts a')].map(el=>el.getBoundingClientRect().height),
        width:document.body.scrollWidth,readingOrder:!!(cards[1]!.compareDocumentPosition(document.querySelector('#review-panel')!)&Node.DOCUMENT_POSITION_FOLLOWING)};
    });
    assert.ok(layout.start>=0&&layout.end<height-2,JSON.stringify({width,...layout}));
    assert.ok(layout.end<=layout.controls&&layout.readingOrder);
    assert.ok(Math.abs(layout.labels-layout.shortcuts)<2,JSON.stringify({width,...layout}));
    assert.ok(layout.width<=width+1&&layout.buttonHeights.every(h=>h>=43));
  }
});
test('R124/125: start with an uploaded file, follow the result and expand the task identifier only when requested',async t=>{
  const {base}=await start(t);
  const p=await pageFor(t,base);
  await p.setInputFiles('#dataset-file','data/rehearsal/weekday.json');
  await p.waitForSelector('#run-button:enabled');await p.click('#run-button');
  await p.waitForSelector('#result-overview:visible');await stable(p);
  assert.equal(await p.evaluate(()=>document.activeElement?.id),'result-overview');
  assert.match(await p.innerText('#weekday-warning'),/达到筛查门槛 10%/);
  const report=await p.getAttribute('#result-brief','href');
  const taskId=report!.split('/')[3]!;
  assert.match(await p.innerText('#run-status'),/DEMO-06.*SKU-610/);
  assert.doesNotMatch(await p.innerText('#run-status'),/run-[0-9a-f]{8}-/);
  await p.click('#run-identity summary');
  assert.ok((await p.innerText('#run-identity')).includes(taskId));
  assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
});
test('R124: a late job completion must not pull the operator out of history search',async t=>{
  const gate=Promise.withResolvers<void>();t.after(()=>gate.resolve());
  const {base}=await start(t,{diagnose:async(c,a,o)=>{await gate.promise;return diagnoseWithTools(c,a,o)}});
  const p=await pageFor(t,base);
  await p.setInputFiles('#dataset-file','data/rehearsal/weekday.json');
  await p.waitForSelector('#run-button:enabled');await p.click('#run-button');
  await p.waitForSelector('#run-cancel:visible');
  await p.fill('#history-query','demo');
  gate.resolve();
  await p.waitForSelector('#result-overview:visible');await stable(p);
  assert.equal(await p.evaluate(()=>document.activeElement?.id),'history-query');
  assert.equal(await p.inputValue('#history-query'),'demo');
  assert.equal(await p.isVisible('#jump-result'),true);
});
