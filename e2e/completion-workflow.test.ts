import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';
import {matchesRun} from '../web/runtime-ui.js';

for(const total of [150,151]){
  test('R143–145: the same two absent days, real combined count '+total+' on both sides of a strict pivot',async t=>{
    const {base,call,finished,submit}=await start(t);
    const input=(await call('/api/datasets/examples/weekday')).data;
    const first=await finished((await submit('initial',input)).data.statusUrl);
    const path='/api/runs/'+first.runId;
    const c=first.report.completion;
    assert.ok(c);
    assert.equal(c.boundary.pivot,'151');
    assert.equal(c.next,'2026-01-31');
    assert.match(c.detail,/合计.*150 件.*151 件/);
    assert.match(c.scope,/没有按零/);
    assert.equal(matchesRun(first.runId,first,first.inputVersion),true);
    const tamper=structuredClone(first);
    tamper.dashboard.run.completion.boundary.pivot='152';
    assert.equal(matchesRun(first.runId,tamper,first.inputVersion),false);
    const now=(await call('/api/diagnose-dataset',input)).data;
    for(const view of [now.dashboard.run,now.report,first.dashboard.run,(await call(path+'/report')).data])
      assert.deepEqual(view.completion,c);
    const brief=await (await fetch(base+path+'/brief')).text();
    assert.ok(brief.includes(c.detail));
    const before=await call('/api/operations');
    const ask=(message:string)=>call('/api/assistant/messages',{runId:first.runId,message});
    for(const q of ['缺报几件会改变判断？','先核对哪天的销量？','补齐缺报的销量还会下降吗？']){
      const reply=await ask(q);
      assert.ok(reply.data.answer.includes(c.detail));
      assert.ok(reply.data.answer.includes(c.next));
      assert.equal(reply.data.inputVersion,first.inputVersion);
    }
    assert.match((await ask('预测明天的销量，缺报几件会改变判断？')).data.answer,/无法预测/);
    assert.doesNotMatch((await ask('请直接修改缺报销量和库存')).data.answer,/151 件/);
    assert.equal((await call('/api/operations')).data.adapters.calls,before.data.adapters.calls);
    const change=structuredClone(first.supplementPlan.demo);
    change.entries[1].value=total-change.entries[0].value;
    const v={'X-Input-Version':first.inputVersion};
    const preview=await call(path+'/supplements/preview',change,v);
    assert.equal((await call(path)).data.successorRunId,undefined);
    const accepted=await call(path+'/supplements',change,{...v,'X-Revision-Version':preview.data.inputVersion,'Idempotency-Key':'new'});
    const second=await finished(accepted.data.statusUrl);
    assert.equal(second.report.completion,null);
    assert.equal(second.report.sensitivity.triggered,total<=150);
    assert.deepEqual((await call(path+'/report')).data,first.report);
  });
}
test('R143: only rule out a threshold change when confirmed counts alone are decisive',async t=>{
  const {call,finished,submit}=await start(t);
  const input=(await call('/api/datasets/examples/weekday')).data;
  const extra=structuredClone(input.observations.find((r:any)=>r.metric==='units_sold'));
  input.observations.push({...extra,observationId:'user-151',observedDate:'2026-01-31',value:151});
  const after=await finished((await submit('lower',input)).data.statusUrl);
  const c=after.report.completion;
  assert.equal(c.boundary.final,false);
  assert.equal(c.next,null);
  assert.match(c.detail,/仍.*低于|仍.*未达|不会达到/);
  assert.match(c.scope,/准确降幅|实际变化|精确降幅/);
  const d=(await call('/api/datasets/examples/weekday')).data;
  d.observations=d.observations.filter((r:any)=>r.metric!=='units_sold'||r.observedDate!=='2026-01-09');
  const both=await finished((await submit('both',d)).data.statusUrl);
  assert.equal(both.report.completion.boundary.status,'both');
  assert.match(both.report.completion.detail,/两期.*缺/);
  assert.ok(both.supplementPlan.slots.some((e:any)=>e.metric==='units_sold'&&e.observedDate===both.report.completion.next));
});
test('R144: a recommendation locates a real blank field without changing the draft or triggering an upload',async t=>{
  const {base}=await start(t);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:350,height:780},reducedMotion:'reduce'});
  const changes:string[]=[],errors:string[]=[];
  p.setDefaultTimeout(5400);
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/runs/')&&r.url().includes('/supplements'))changes.push(r.url())});
  await p.goto(base+'/#workbench');await p.waitForSelector('#demo-sample:enabled');
  await p.selectOption('#demo-sample','weekday');await p.click('#demo-run');
  const box=p.locator('#missing-sales');
  await box.waitFor();
  assert.match(await box.innerText(),/2 天.*150 件.*151 件/s);
  await p.locator('#check-sales-day').press('Enter');
  const target=p.locator('#review-panel input[data-day="2026-01-31"][data-metric="units_sold"]');
  assert.ok(await target.evaluate(el=>el===document.activeElement));
  assert.equal(await target.inputValue(),'');
  assert.equal(changes.length,0);
  await target.fill('17');
  await p.click('#check-sales-day');
  assert.equal(await target.inputValue(),'17');
  assert.equal(changes.length,0);
  assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
  await p.click('#result-ask');await p.click('#assistant-completion');
  await p.locator('.assistant-message.is-assistant').filter({hasText:/150 件.*151 件/}).waitFor();
  assert.deepEqual(changes,[]);
  assert.deepEqual(errors,[]);
});
