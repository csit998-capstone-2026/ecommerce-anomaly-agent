import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {provider,register,type Mode} from '../scripts/chain/plan.ts';
import {start} from './operator-service.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {localTokenizer} from '../src/experiments/replay.ts';

async function session(t:TestContext){
  const cases=await register();
  let n=0,step:Mode='early';
  const errors:string[]=[],attempts:Array<ReturnType<typeof provider>>=[];
  const {base,call}=await start(t,{contextTokenCounter:await localTokenizer(),
    snapshotProvider(input,version){
      const sample=cases.find(r=>r.input.diagnosisCase.caseId===input.diagnosisCase.caseId);
      assert.ok(sample?.next);
      const run=provider(input,version,{mode:step,focus:step==='approval'?[sample.next]:
        step==='exhausted'?['units_sold',sample.next]:['units_sold'],paired:false},'local');
      attempts.push(run);return run.tools;
    },
    diagnose(c,tools,options){return diagnoseWithTools(c,tools,{...options,contextWindowTokens:15392})},
  });
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:320,height:762},reducedMotion:'reduce'});
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(6000);
  await p.goto(base+'/#workbench');
  const trail=p.locator('#read-trail'),summary=trail.locator('summary');
  async function launch(mode:Mode){
    step=mode;
    const data=cases.filter(x=>x.next)[n++]!.input;
    const pre=p.waitForResponse(r=>r.url().endsWith('/api/datasets/validate'));
    await p.locator('#dataset-file:enabled').setInputFiles({
      name:'daily.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
    assert.equal((await pre).status(),200);
    await p.locator('#run-button:enabled').waitFor();
    assert.ok(!await trail.isVisible());
    assert.equal(await trail.locator('li').count(),0);
    const receive=p.waitForResponse(r=>r.url().endsWith('/api/runs')&&r.status()===202);
    await p.click('#run-button');
    const {runId}=await (await receive).json();
    const ok=!['blocked','exhausted'].includes(mode);
    await p.waitForSelector(ok?'#report-link[href="/api/runs/'+runId+'/report"]':'#run-error:visible');
    const job=(await call('/api/runs/'+runId)).data;
    assert.equal(job.status,ok?'completed':'failed');
    assert.equal(await trail.isVisible(),true);
    assert.ok(!await trail.evaluate(el=>el.hasAttribute('open')));
    const instance=attempts.at(-1)!;
    assert.equal(instance.forbidden,0);
    assert.equal(instance.events.length,job.progress.reads);
    return {runId,job,instance};
  }
  async function fit(target='#read-trail'){
    assert.deepEqual(errors,[]);
    assert.ok(await p.locator(target).evaluate(el=>document.documentElement.scrollWidth<=innerWidth+1&&
      [...el.querySelectorAll('*')].every(e=>!e.clientWidth||e.scrollWidth<=e.clientWidth+1)));
  }
  return {p,trail,summary,launch,fit,call,attempts};
}

test('R396–399: navigate from M3 to real physical attempts and from M2 to original evidence with a tight budget',async t=>{
  const {p,trail,summary,launch,fit,call,attempts}=await session(t);
  const {runId,job,instance}=await launch('early');
  const count=instance.events.length;
  const controls=p.locator('#module-path button');
  await controls.nth(2).press('Enter');
  await p.locator('#path-detail button[aria-controls="read-trail"]').press('Enter');
  assert.ok(await trail.evaluate(el=>el.hasAttribute('open')));
  assert.ok(await summary.evaluate(el=>el===document.activeElement&&el.getBoundingClientRect().top>100));
  const rows=trail.locator('li');
  assert.equal(await rows.count(),count);
  assert.match(await rows.nth(0).innerText(),/销量.*索引.*核对不符/s);
  assert.match(await rows.nth(2).innerText(),/销量.*扫描.*核对通过/s);
  assert.match(await trail.innerText(),/恢复/);
  await fit();
  const visible=p.waitForResponse(x=>x.url().endsWith('/api/runs/'+runId));
  await p.click('#run-refresh');await visible;
  await p.waitForSelector('#read-trail[open]');
  await trail.getByRole('button',{name:'返回调用决策'}).press('Enter');
  assert.ok(await controls.nth(2).evaluate(el=>el===document.activeElement&&el.getBoundingClientRect().top>100));
  assert.equal(await controls.nth(2).getAttribute('aria-pressed'),'true');
  await controls.nth(1).press('Enter');
  const links=p.locator('#path-detail a');
  const n=job.report.evidence.length;
  assert.equal(await links.count(),n);
  const excluded=job.report.context.omittedIds;
  assert.ok(excluded.length>0&&excluded.length<n);
  assert.equal(await links.filter({hasText:'未纳入'}).count(),excluded.length);
  await fit('#path-detail');
  const link=links.filter({hasText:'未纳入'}).first();
  const target=await link.getAttribute('href');assert.ok(target?.startsWith('#evidence/'+runId+'/'));
  await link.press('Enter');
  await p.waitForFunction(id=>document.getElementById(id)?.hasAttribute('open'),target.slice(1));
  assert.equal(instance.events.length,count);
  assert.equal(attempts.length,1);
  assert.equal((await call('/api/operations')).data.counts.reads,count);
  await fit('#path-detail');
});
test('R396–399: limit, recovered first read then new mismatch, and non-executed gate all present separately',async t=>{
  const {p,trail,summary,launch,fit}=await session(t);
  const first=await launch('blocked');
  assert.match(await p.locator('#run-error').innerText(),/保留原.*版本.*权限/);
  await summary.press('Enter');
  assert.equal(first.instance.events.length,2);
  assert.match(await p.innerText('#run-progress'),/未生成报告/);
  assert.doesNotMatch(await p.innerText('#run-progress'),/等待/);
  assert.ok(!await trail.getByRole('button',{name:'返回调用决策'}).isVisible());
  assert.equal(await trail.locator('li').count(),3);
  const hold=await trail.locator('li').last().innerText();
  assert.match(hold,/需审批.*未执行/);
  assert.doesNotMatch(hold,/μs| ms|核对通过/);
  assert.ok(!await p.locator('#report-link').isVisible());
  await fit();
  await launch('exhausted');
  await summary.press('Enter');
  assert.match(await trail.innerText(),/1 项.*恢复.*1 项.*未.*未发布/);
  assert.doesNotMatch(await trail.innerText(),/需审批/);
  await fit();
  await launch('approval');
  assert.match(await p.locator('#path-detail').innerText(),/本次未完成额外查询/);
  assert.doesNotMatch(await p.locator('#path-detail').innerText(),/新证据|重新排序/);
  assert.equal(await p.locator('#module-path button').last().getAttribute('aria-pressed'),'true');
  await summary.press('Enter');
  assert.match(await trail.innerText(),/需审批.*未执行/);
  assert.doesNotMatch(await trail.innerText(),/未发布|核对不符/);
  await fit();
});
