import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {type BusinessDataset} from '../src/data/json-tools.ts';

function damaged(kind:'omit'|'both'|'restricted'|'swap'|'dual'|'copy'|'exception'){
  const calls:string[]=[];
  const snapshotProvider=(data:BusinessDataset,version:string)=>{
    const tools=createSnapshotReadTools(data,version);
    if(kind==='copy')data.observations[0].value=567891;
    for(const route of tools.routing!.routes){
      const query=route.adapter.queryMetric;
      route.adapter.queryMetric=async(metric,signal)=>{
        calls.push(metric+'-'+route.kind);
        const rows=await query(metric,signal);
        if(metric!=='units_sold'&&!(kind==='dual'&&metric==='visitors'))return rows;
        if(route.kind==='scan'&&kind!=='both')return rows;
        if(kind==='swap')rows[0].value=654321;
        else if(kind==='exception')throw Error('secret-backend-source');
        else if(kind!=='copy')rows.shift();
        return rows;
      };
      if(kind==='restricted'&&route.kind==='scan')route.adapter.queryPolicy=()=>({businessRisk:1,prerequisiteMet:true});
    }
    return tools;
  };
  return {calls,snapshotProvider};
}

for(const kind of ['omit','swap','dual','exception','copy'] as const){
  test('R53-R57: real index then local repair yields unchanged business evidence for '+kind,async t=>{
    const {snapshotProvider,calls}=damaged(kind);
    const {call,example,finished,submit}=await start(t,{snapshotProvider});
    const clean=await start(t);
    const ref=(await clean.call('/api/diagnose-dataset',example)).data;
    const task=await finished((await submit('one')).data.statusUrl);
    assert.equal(task.status,'completed');
    assert.equal(calls.filter(s=>s==='units_sold-index').length,1);
    assert.equal(calls.filter(s=>s==='visitors-index').length,1);
    assert.equal(calls.filter(s=>s==='units_sold-scan').length,kind==='copy'?0:1);
    assert.equal(calls.filter(s=>s==='visitors-scan').length,kind==='dual'?1:0);
    assert.equal(task.report.repairRounds,kind==='copy'?0:1);
    const failures=kind==='copy'||kind==='exception'?0:kind==='dual'?2:1;
    assert.equal(task.integrity.rejected,failures);
    assert.equal(task.integrity.recovered,failures);
    assert.equal(task.integrity.unresolved,0);
    assert.equal(task.integrity.checked,task.integrity.verified+failures);
    for(const k of ['recommendation','evidence','ranking','verification','salesSummary','outcome','figures','inputVersion']){
      assert.deepEqual(task.report[k],ref.report[k],k);
    }
    assert.doesNotMatch(JSON.stringify(task.report),/secret-backend-source|654321|567891/);
    const direct=await call('/api/diagnose-dataset',example);
    assert.equal(direct.status,200);
    assert.deepEqual(direct.data.report.evidence,ref.report.evidence);
    const ops=(await call('/api/operations')).data;
    assert.equal(ops.integrity.recovered,2*failures);
    assert.equal(ops.integrity.rejected,2*failures);
    assert.equal(ops.integrity.checked,ops.integrity.verified+ops.integrity.rejected);
    assert.equal(ops.adapters.metrics.units_sold.errors,kind==='copy'?0:2);
    assert.equal(ops.counts.replayed,0);
    assert.equal(ops.counts.repairs,kind==='copy'?0:1);
  });
}

for(const kind of ['both','restricted'] as const){
  test('R54: never publish a damaged result, even when a replacement path is unavailable: '+kind,async t=>{
    const {snapshotProvider,calls}=damaged(kind);
    const {call,submit,example,finished}=await start(t,{snapshotProvider});
    const first=(await submit('blocked')).data;
    const task=await finished(first.statusUrl);
    assert.equal(task.status,'failed');
    assert.equal(task.failureCode,'inconsistent');
    assert.equal(task.report,undefined);
    assert.equal(task.integrity.unresolved,1);
    assert.equal(task.integrity.rejected,kind==='both'?2:1);
    assert.equal((await call(first.statusUrl+'/brief')).status,409);
    assert.equal((await call('/api/assistant/messages',{message:'查询',runId:first.runId})).status,409);
    const direct=await call('/api/diagnose-dataset',example);
    assert.equal(direct.status,500);
    assert.equal(direct.data.code,'INCONSISTENT_REPORT');
    assert.equal(calls.filter(s=>s==='units_sold-scan').length,kind==='both'?2:0);
    assert.equal((await call('/api/operations')).data.integrity.recovered,0);
  });
}

test('R56: only disrupted tasks show a recovery note and the status panel reports actual verified batches',async t=>{
  const {snapshotProvider}=damaged('omit');
  const {base}=await start(t,{snapshotProvider});
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:360,height:810},reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  await page.goto(base+'/#workbench');
  await page.click('#demo-run');
  await page.waitForSelector('#result-overview');
  assert.match(await page.innerText('#batch-note'),/1.*重新读取.*核对一致/);
  await page.click('#operations>summary');
  await page.locator('#operations-integrity').filter({hasText:'重新核对通过 1'}).waitFor();
  assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
});
