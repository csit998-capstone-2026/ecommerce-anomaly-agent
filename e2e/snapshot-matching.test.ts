import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';
import {matchesRun} from '../web/runtime-ui.js';

const signature='uci-online-retail-201109';

test('R37: the entire public catalogue matches through normal intake; text, sku and case alone never suffice',async t=>{
  const {call}=await start(t);
  const list=(await call('/api/evaluations/sensitivity')).data.public.rows;
  assert.equal(list.length,60);
  const items=new Set();
  for(const {id} of list){
    const data=(await call('/api/datasets/uci/'+id)).data;
    const response=await call('/api/datasets/validate',Object.fromEntries(Object.entries(data).reverse()));
    assert.equal(response.status,200);
    assert.equal(response.data.sourceDeclaration?.catalogMatch,signature,id);
    assert.equal(response.data.sourceDeclaration.authenticated,false);
    items.add(response.data.inputVersion);
  }
  assert.equal(items.size,60);
  const data=(await call('/api/datasets/uci-example')).data;
  for(const variant of [{...data,synthetic:true},{...data,provenance:'10.24432/C5BW33'},
    {...data,observations:data.observations.toReversed()}]){
    const response=await call('/api/datasets/validate',variant);
    assert.equal(response.status,200);
    assert.equal(response.data.sourceDeclaration.catalogMatch,undefined);
  }
});

test('R38: same result source for direct calls, jobs, exports and revisions, with an exact-match negative control',async t=>{
  const {base,call,submit,finished}=await start(t);
  const data=(await call('/api/datasets/uci-example')).data;
  const direct=await call('/api/diagnose-dataset',data);
  assert.equal(direct.data.sourceDeclaration.catalogMatch,signature);
  const receipt=(await submit('actual',data)).data;
  const original=await finished(receipt.statusUrl);
  for(const view of [receipt,original,original.report,original.dashboard,direct.data.report,direct.data.dashboard,
    (await call(receipt.statusUrl+'/report')).data,(await call('/api/runs')).data.runs[0]]){
    assert.deepEqual(view.sourceDeclaration,direct.data.sourceDeclaration);
  }
  const brief=async (path:string)=>(await fetch(base+path+'/brief')).text();
  assert.match(await brief(receipt.statusUrl),/与内置.*一致.*Chen \(2015\).*CC BY 4\.0/);
  const cloned=structuredClone(data);
  cloned.observations.find((r:any)=>r.value>0).value++;
  const edited=await submit('changed',cloned);
  const updated=await finished(edited.data.statusUrl);
  assert.equal(updated.sourceDeclaration.catalogMatch,undefined);
  assert.equal(updated.sourceDeclaration.authenticated,false);
  assert.match(await brief(edited.data.statusUrl),/声明.*未经核验/);
  assert.doesNotMatch(await brief(edited.data.statusUrl),/与内置.*一致/);

  const {metric,observedDate}=original.supplementPlan.slots[0];
  const input={source:'test-adjustment',sourceUpdatedAt:'2012-01-02T01:00:00Z',fetchedAt:'2012-01-02T02:00:00Z',
    entries:[{metric,observedDate,value:1}]};
  const path=receipt.statusUrl+'/supplements';
  const headers={'X-Input-Version':original.inputVersion};
  const preview=await call(path+'/preview',input,headers);
  assert.equal(preview.status,200);
  const revision=await call(path,input,{...headers,'X-Revision-Version':preview.data.inputVersion,'Idempotency-Key':'revision'});
  assert.equal(revision.status,202);
  const current=await finished(revision.data.statusUrl);
  assert.equal(current.status,'completed');
  assert.equal(current.report.sourceDeclaration.catalogMatch,undefined);
  assert.match(await brief(revision.data.statusUrl),/未经核验/);
  assert.equal((await call(receipt.statusUrl)).data.sourceDeclaration.catalogMatch,signature);
  assert.ok(matchesRun(original.runId,original,original.inputVersion));
  for(const view of ['dashboard','report']){
    const broken=structuredClone(original);
    delete broken[view].sourceDeclaration.catalogMatch;
    assert.equal(matchesRun(original.runId,broken,original.inputVersion),false,view);
  }
});

test('R39: historical reports keep the correct provenance even after another input is selected',async t=>{
  const {base,call,submit,finished}=await start(t);
  const data=(await call('/api/datasets/uci-example')).data;
  const original=await finished((await submit('public',data)).data.statusUrl);
  data.observations.find((r:any)=>r.value>0).value+=10;
  const changed=await finished((await submit('mine',data)).data.statusUrl);
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:360,height:815},reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  await page.goto(base+'/#history');
  await page.waitForSelector('[data-run-id="'+original.runId+'"]');
  assert.match(await page.innerText('#run-history'),/UCI 公开汇总/);
  for(const run of [original,changed,original]){
    await page.click('a[href="#history"]');
    await page.click('[data-run-id="'+run.runId+'"]');
    await page.waitForFunction(id=>document.querySelector('#result-brief')?.getAttribute('href')?.includes(id),run.runId);
    if(run===original){
      assert.match(await page.innerText('#demo-verdict'),/UCI 历史交易/);
      assert.match(await page.textContent('#assistant-linked'),/UCI/);
      assert.match(await page.innerText('#provenance-banner'),/与内置.*一致/);
      assert.match(await page.innerText('#coverage-note'),/CC BY 4.0.*缺日不补零/);
      assert.match(await page.textContent('#supplement-form'),/无其他来源.*留空/);
    }else{
      assert.doesNotMatch(await page.innerText('#demo-verdict'),/UCI 历史交易/);
      assert.doesNotMatch(await page.textContent('#assistant-linked'),/UCI/);
      assert.match(await page.innerText('#provenance-banner'),/未验证/);
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  }
});
test('R39: if a selected public sample is changed in transit the demo does not submit it',async t=>{
  const {base,call}=await start(t);
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/api/datasets/uci-example',async route=>{
    const original=(await call('/api/datasets/uci-example')).data;
    original.observations.find((r:any)=>r.value>0).value++;
    return route.fulfill({json:original});
  });
  await page.goto(base+'/#workbench');
  await page.selectOption('#demo-sample','uci');
  await page.click('#demo-run');
  await page.waitForSelector('#demo-feedback:text("样例版本不匹配")');
  assert.equal((await call('/api/runs')).data.count,0);
  assert.equal(await page.isDisabled('#run-button'),true);
});
