import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';
import {countDataset} from '../test/count-fixtures.ts';

test('R278: switching through tied, delayed, absent and earlier hits only shows the active dated records',async t=>{
  const {base,call,submit,finished}=await start(t);
  const ids:string[]=[];
  const cases=[
    {after:[84],changed:14,match:/结果为 2025-01-22.*复算结果为 没有日期越过单日门槛/s},
    {after:[85,25],changed:1,match:/结果为 2025-01-23.*复算结果为 2025-01-22/s},
    {after:[60],changed:0},
    {after:[84,25],changed:14,match:/结果为 2025-01-22.*复算结果为 2025-01-23/s},
    {after:[85,85,85],changed:3,match:/结果为没有日期.*复算结果为 2025-01-24/s},
  ];
  for(const [i,row] of cases.entries()){
    const d=countDataset(21,j=>[[50,125,125][Math.floor(j/7)]!,120,40],row.after.map(n=>[n,20,9]));
    const out=await finished((await submit('dated-'+i,d)).data.statusUrl);
    assert.equal(out.status,'completed');
    ids.push(out.runId);
  }
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:820},reducedMotion:'reduce'});
  page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const before=(await call('/api/operations')).data;
  await page.goto(base+'/#workbench');
  const panel=page.locator('#onset-review');
  for(const [i,row] of cases.entries()){
    await page.click('#run-history [data-run-id="'+ids[i]+'"]');
    await page.waitForSelector('#result-download[href="'+base+'/api/runs/'+ids[i]+'/report"]');
    assert.equal(await panel.evaluate(el=>(el as HTMLDetailsElement).open),false);
    assert.equal(await panel.locator('li').count(),row.changed);
    if(!row.match){assert.ok(await panel.isHidden());continue}
    await panel.locator('summary').press('Enter');
    assert.match(await panel.innerText(),row.match);
    assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth+1),true);
  }
  const after=(await call('/api/operations')).data;
  assert.equal(after.counts.accepted,before.counts.accepted);
  assert.equal(after.adapters.calls,before.adapters.calls);
  assert.deepEqual(errors,[]);
});
