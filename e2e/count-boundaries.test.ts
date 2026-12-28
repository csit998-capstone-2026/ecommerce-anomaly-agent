import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';
import {borderline,dateOf} from '../test/count-fixtures.ts';

test('R267–268: upload, download, reversal and omission review agree on the strict first day',async t=>{
  const {call,submit,finished,base}=await start(t);
  const input=borderline();
  const task=await finished((await submit('onset-exact',input)).data.statusUrl);
  const reversed=(await call('/api/diagnose-dataset',{...input,observations:input.observations.toReversed()})).data;
  assert.notEqual(task.inputVersion,reversed.inputVersion);
  const output=(await call('/api/runs/'+task.runId+'/report')).data;
  assert.deepEqual(output,task.report);
  for(const r of [output,reversed.report]){
    const evidence=r.evidence.find((e:any)=>e.cause==='traffic_decline');
    assert.equal(evidence.salesDropDay,dateOf(18));
    assert.equal(evidence.eventDay,dateOf(17));
    assert.deepEqual(r.verification,output.verification);
  }
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:345,height:860}});
  page.setDefaultTimeout(6000);
  await page.goto(base+'/#workbench');
  await page.click('#run-history [data-run-id="'+task.runId+'"]');
  await page.click('#onset-review summary');
  assert.match(await page.innerText('#onset-review'),/原始单日筛查结果为 2025-01-19.*复算结果为 2025-01-18/s);
  assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth+1),true);
});
