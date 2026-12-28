import {test} from 'node:test';
import assert from 'node:assert/strict';
import {start} from './operator-service.ts';
import {fixedReview,type Audit} from '../scripts/immutable/controller.ts';
import {casesFor} from '../scripts/market/generate.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {matchesRun,readDetails} from '../web/runtime-ui.js';
import {chromium} from 'playwright-core';

const source=()=>{
  const d=casesFor('confirmation',4)[10]!.input;
  const first=d.observations.find(x=>x.metric==='units_sold')!;
  d.observations.push({...first,source:'independent',observationId:'only-counterexample',value:first.value!+4});
  return d;
};
test('R472/R482: paired sessions with different content are charged once and the outcome can be verified and downloaded',async t=>{
  const notes:Audit[]=[];
  const {call,example,submit,finished}=await start(t,{...fixedReview('project',a=>notes.push(a)),
    contextTokenCounter:await localTokenizer()});
  const files=[source(),example,casesFor('confirmation',4)[10]!.input];
  const n=files.length;
  const runs=await Promise.all(files.map(async(input,i)=>{
    const version=versionOf(input),key='test-local-'+i;
    const [a,b]=await Promise.all([submit(key,input,version),submit(key,input,version)]);
    assert.deepEqual([a.status,b.status],[202,202]);
    assert.equal(a.data.runId,b.data.runId);
    assert.deepEqual([a.data.replayed,b.data.replayed].sort(),[false,true]);
    const job=await finished(b.data.statusUrl);
    assert.equal(job.status,'completed');assert.ok(matchesRun(job.runId,job,version));
    assert.deepEqual((await call(b.data.statusUrl+'/report')).data,job.report);
    const r=await call('/api/runs/receipt',{intentVersion:version},{'Idempotency-Key':key});
    assert.equal(r.data.runId,job.runId);assert.equal(r.data.inputVersion,version);
    return job;
  }));
  assert.equal(new Set(runs.map(x=>x.runId)).size,n);
  assert.equal(notes.length,n);
  const [disagreement,ordinary,limited]=runs;
  assert.equal(disagreement.report.verification.salesGap,'conflict');
  assert.equal(disagreement.progress.blocked,1);
  assert.match(disagreement.report.verification.reason,/同一版本/);
  assert.equal(ordinary.progress.blocked,0);assert.doesNotMatch(ordinary.report.verification.reason,/同一版本/);
  assert.equal(limited.progress.blocked,1);assert.equal(limited.report.queriedMetrics.length,4);
  for(const run of runs){
    const details=readDetails(run);
    assert.equal(details.rows.length,run.progress.reads+run.progress.blocked);
    assert.equal(run.integrity.checked,run.progress.reads);
    assert.equal(run.integrity.unresolved,0);
  }
  const {counts:c,adapters}= (await call('/api/operations')).data;
  assert.deepEqual([c.completed,c.accepted,c.replayed,c.blocked],[n,n,n,2]);
  assert.equal(c.reads,runs.reduce((s,x)=>s+x.report.queriedMetrics.length,0));
  assert.equal(adapters.calls,c.reads);
});

test('R482: actual browser isolates an unchanged sales conflict and explains why a new source is required',async t=>{
  const {base,call}=await start(t,{...fixedReview('project'),contextTokenCounter:await localTokenizer()});
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:362,height:818},reducedMotion:'reduce'});page.setDefaultTimeout(6000);
  await page.goto(base+'/#workbench');
  await page.locator('#dataset-file:enabled').setInputFiles({
    name:'missing.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(source()))});
  await page.click('#run-button:enabled');await page.waitForSelector('#report-link:visible');
  assert.match(await page.textContent('#trace-list') as string,/同一版本/);
  assert.match(await page.textContent('#result-overview') as string,/冲突|无法|不能/);
  assert.equal((await call('/api/operations')).data.adapters.calls,2);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
});
