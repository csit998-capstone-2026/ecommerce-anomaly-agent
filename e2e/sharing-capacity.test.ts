import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';

test('R159–162: simultaneous joins stop at a finite limit. A fresh task gets through and receipt protection remains exact',async t=>{
  const {call,example,finished}=await start(t,{maxRecords:1,maxKeys:7,keyRetentionMs:60_000});
  const version=(await call('/api/datasets/validate',example)).data.inputVersion;
  const submit=(key:string,policy='reuse')=>call('/api/runs',example,{
    'Idempotency-Key':key,'X-Input-Version':version,'X-Run-Policy':policy});
  const first=await finished((await submit('owner')).data.statusUrl);
  const all=await Promise.all(Array.from({length:12},async(_,i)=>({key:'alias-'+i,...await submit('alias-'+i)})));
  const joined=all.filter(r=>r.status===202),denied=all.filter(r=>r.status===429);
  assert.equal(joined.length,5);
  assert.equal(denied.length,7);
  assert.ok(joined.every(r=>r.data.runId===first.runId&&r.data.reuse==='report'));
  assert.ok(denied.every(r=>r.data.code==='SHARE_CAPACITY'&&!r.headers.has('retry-after')));
  for(const {key} of joined)assert.equal((await submit(key,'fresh')).data.runId,first.runId);
  const lookup=(key:string)=>call('/api/runs/receipt',{intentVersion:version},{'Idempotency-Key':key});
  assert.equal((await lookup(denied[0].key)).status,404);
  const before=(await call('/api/operations')).data;
  assert.equal(before.keys.available,1);
  assert.equal(before.sharing.refused,7);
  assert.equal(before.counts.rejected,7);
  assert.equal(before.counts.evictions,0);
  assert.equal(before.sharing.aliasLimit,5);
  assert.ok(before.http.issues.some((r:any)=>r.reason==='sharing'));
  const fresh=await submit(denied[0].key,'fresh');
  assert.equal(fresh.status,202);
  assert.notEqual(fresh.data.runId,first.runId);
  assert.equal((await finished(fresh.data.statusUrl)).status,'completed');
  assert.equal((await lookup(joined[0].key)).status,410);
  const next=await submit('too-soon','fresh');
  assert.equal(next.data.code,'KEY_CAPACITY');
  assert.ok(Number(next.headers.get('retry-after'))>0);
  const after=(await call('/api/operations')).data;
  assert.equal(after.keys.protected,6);
  assert.equal(after.keys.available,0);
  assert.equal(after.sharing.retainedAliases,0);
  assert.equal(after.counts.accepted,2);
});

test('R161/162: the operator can choose to run separately after a confirmed reuse refusal without re-uploading',async t=>{
  const {base,example,call,finished}=await start(t,{maxRecords:1,maxKeys:3});
  const v=(await call('/api/datasets/validate',example)).data.inputVersion;
  for(const key of ['owner','join']){
    const accepted=await call('/api/runs',example,{'Idempotency-Key':key,'X-Input-Version':v,'X-Run-Policy':'reuse'});
    await finished(accepted.data.statusUrl);
  }
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce',viewport:{width:360,height:802}});
  page.setDefaultTimeout(6500);
  await page.goto(base+'/#workbench');
  await page.locator('#dataset-file:enabled').waitFor({state:'attached'});
  await page.setInputFiles('#dataset-file','data/mock-v1/files/examples/sample-02.json');
  await page.click('#run-button:enabled');
  await page.waitForSelector('#run-error:visible');
  assert.match(await page.innerText('#run-error'),/共享.*近期任务.*单独/);
  assert.equal(await page.isVisible('#pending-receipts'),false);
  assert.equal(await page.isChecked('#reuse-existing'),true);
  await page.uncheck('#reuse-existing');
  await page.click('#run-button:enabled');await page.waitForSelector('#report-link:visible');
  await page.click('[data-view="workbench"]');
  await page.click('#operations>summary');
  await page.locator('#operations-keys').filter({hasText:/共享.*拒绝 1/}).waitFor();
  const stats=(await call('/api/operations')).data;
  assert.equal(stats.counts.accepted,2);
  assert.equal(stats.counts.rejected,1);
  assert.equal(stats.counts.evictions,1);
});
