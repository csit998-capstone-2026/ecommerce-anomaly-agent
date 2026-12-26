import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {setTimeout as wait} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';

function conserved(http:any){
  const n=http.counts;
  assert.equal(n.total,n.active+n.responded+n.rejected+n.failed+n.disconnected);
  for(const key of Object.keys(n)){
    assert.equal(n[key],http.operations.reduce((prev:number,row:any)=>prev+row.counts[key],0),key);
  }
}

test('R40-R42: parallel traffic, response tracing, bounded requests, disconnect, no operational data disclosure',async t=>{
  const {base,call,example,submit,finished}=await start(t,{maxBodyReads:1});
  const snap=async()=>{const http=(await call('/api/operations')).data.http;assert.ok(http);conserved(http);return http};
  const startStats=await snap();
  await call('/api/health');
  await fetch(base+'/index.html');
  assert.deepEqual(await snap(),startStats);
  const versions=await call('/api/datasets/validate',example);
  const accepted=await submit('private-initiative',example,versions.data.inputVersion);
  await finished(accepted.data.statusUrl);
  const wrong=await call('/api/runs',example,{'X-Input-Version':'SECRET-CLIENT-DATA','X-Request-Id':'trusted-guess'});
  assert.equal(wrong.status,412);
  const id=wrong.headers.get('x-request-id');
  assert.match(id!,/^[a-f0-9-]{36}$/);
  assert.notEqual(id,accepted.headers.get('x-request-id'));
  const first=await snap();
  assert.equal(first.issues[0].id,id);
  assert.equal(first.issues[0].operation,'submit');
  assert.equal(first.issues[0].reason,'version');
  const exportResponse=await fetch(base+accepted.data.statusUrl+'/brief');
  assert.equal(exportResponse.status,200);
  assert.match(exportResponse.headers.get('x-request-id')!,/^[a-f0-9-]{36}$/);
  await exportResponse.text();
  const partial=request(base+'/api/runs',{method:'POST',headers:{'Content-Type':'application/json'}});
  partial.on('error',()=>{});
  partial.write('{"do-not-log-this":');
  try{
    for(let i=0;i<120&&(await snap()).counts.active!==1;i++)await wait(10);
    const during=await snap();
    assert.equal(during.counts.active,1);
    const refused=await call('/api/datasets/validate',example);
    assert.equal(refused.status,429);
    assert.equal((await snap()).issues[0].reason,'busy');
  }finally{partial.destroy();}
  for(let i=0;i<120&&(await snap()).counts.active!==0;i++)await wait(10);
  const closed=await snap();
  assert.equal(closed.counts.disconnected,1);
  assert.equal(closed.issues[0].status,null);
  const group=await Promise.all(Array.from({length:30},(_,i)=>call(i%3===2?accepted.data.statusUrl:
    '/api/secret-path-'+i+'?name=private-initiative')));
  const mixed=await snap();
  assert.equal(mixed.counts.total-closed.counts.total,30);
  assert.equal(mixed.counts.rejected-closed.counts.rejected,20);
  assert.equal(mixed.counts.responded-closed.counts.responded,10);
  assert.equal(mixed.counts.active,0);
  assert.equal(mixed.issues.length,12);
  assert.equal(new Set(group.map(r=>r.headers.get('x-request-id'))).size,30);
  const rejected=new Set(group.filter(r=>r.status===404).map(r=>r.headers.get('x-request-id')));
  assert.ok(mixed.issues.every((v:any)=>rejected.has(v.id)&&v.operation==='other'&&v.status===404));
  assert.doesNotMatch(JSON.stringify(mixed),/secret-path|do-not-log-this|private-initiative|trusted-guess|SECRET-CLIENT-DATA|sample-02|p-6e73ee6e|run-[a-f0-9-]+|api\//);
  const other=await start(t);
  const fresh=(await other.call('/api/operations')).data.http;
  assert.equal(fresh.counts.total,startStats.counts.total);
  assert.deepEqual(fresh.issues,[]);
});

test('R43: operator sees matching reference and remedy after an actual preflight error without leaking the file',async t=>{
  const {base,example}=await start(t);
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:810},reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  await page.goto(base+'/#workbench');
  await page.waitForSelector('#dataset-file:enabled',{state:'attached'});
  const seen=page.waitForResponse(r=>r.url().endsWith('/api/datasets/validate'));
  example.observations[1].value=-44;
  const payload={...example,provenance:'private-owner-marker'};
  await page.setInputFiles('#dataset-file',{name:'private-raw-data.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(payload))});
  const failed=await seen;
  assert.equal(failed.status(),400);
  const id=failed.headers()['x-request-id'];
  await page.locator('#validation-summary').filter({hasText:id}).waitFor({state:'attached'});
  assert.match(await page.textContent('#validation-summary'),/记录|第 2/);
  await page.locator('#operations>summary').press('Enter');
  // The nested disclosure is inserted after a network round trip. press() alone
  // can send Enter to the still-focused parent, closing it before data arrives.
  await page.locator('#operations-http>summary').waitFor({state:'visible'});
  await page.locator('#operations-http>summary').press('Enter');
  await page.waitForSelector('#operations-issues li');
  const box=await page.innerText('#operations-http');
  assert.ok(box.includes(id));
  assert.match(box,/数据预检.*400/);
  assert.match(box,/检查.*输入|检查.*文件/);
  assert.match(box,/P95/);
  assert.doesNotMatch(box,/private-owner|private-raw|p-6e73ee6e|run-[a-f0-9-]+|stock_on_hand/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.route('**/api/operations',r=>r.abort(),{times:1});
  await page.click('#operations-refresh');
  await page.locator('#operations-stamp').filter({hasText:'无法读取'}).waitFor();
  assert.equal(await page.locator('#operations-issues li').count(),0);
  assert.equal(await page.isVisible('#operations-http'),false);
});
