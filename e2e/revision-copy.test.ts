import {test,before,after,type TestContext} from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {chromium,type Browser,type Page} from 'playwright-core';
import {start} from './operator-service.ts';
import {versionOf} from '../src/runtime/requests.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser?.close()});

async function freshProcess(t:TestContext){
  const child=spawn(process.execPath,['src/server.ts'],{
    stdio:['ignore','pipe','inherit'],env:{...process.env,PORT:'0'}});
  t.after(async()=>{
    if(child.exitCode===null&&child.signalCode===null){
      const end=once(child,'exit',{signal:AbortSignal.timeout(9000)});
      child.kill('SIGTERM');
      await end;
    }
  });
  const [out]=await once(child.stdout,'data',{signal:AbortSignal.timeout(12000)});
  const url=String(out).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(url);
  return url;
}
const day='input[data-day="2026-01-31"][data-metric="units_sold"]';
const input=(content:any)=>({name:'private-previous.json',mimeType:'application/json',
  buffer:Buffer.isBuffer(content)?content:Buffer.from(typeof content==='string'?content:JSON.stringify(content))});
async function open(t:TestContext,base:string){
  const p=await browser.newPage({viewport:{width:338,height:790},timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  p.setDefaultTimeout(6400);
  const errors:string[]=[];
  t.after(async()=>{await p.close();assert.deepEqual(errors,[])});
  p.on('pageerror',e=>errors.push(e.message));
  await p.goto(base+'/#workbench');
  await p.waitForSelector('#dataset-file:enabled',{state:'attached'});
  return p;
}
async function preview(p:Page){
  await p.click('#supplement-form summary');
  await p.fill(day,'100');
  await p.fill('input[data-day="2026-02-01"][data-metric="units_sold"]','100');
  await p.fill('#supplement-source','周末复核数据');
  await p.fill('#supplement-updated','2026-02-04T09:30');
  await p.fill('#supplement-fetched','2026-02-04T10:00');
  await p.click('#revision-preview');await p.waitForSelector('#revision-confirm');
  assert.equal(await p.locator('#revision-copy').count(),1);
}
test('R192–196: save the complete preview, then import it into a clean server process without the original run',async t=>{
  const {base,call}=await start(t);
  const p=await open(t,base);
  await p.selectOption('#demo-sample','weekday');await p.click('#demo-run');
  await preview(p);
  const parent=(await call((await p.getAttribute('#report-link','href'))!)).data;
  const requests:string[]=[];
  p.on('request',r=>{if(r.method()==='POST')requests.push(r.url())});
  const [file]=await Promise.all([p.waitForEvent('download'),p.locator('#revision-copy').press('Enter')]);
  const bytes=await readFile(await file.path());
  const data=JSON.parse(bytes.toString()),version=versionOf(data);
  assert.equal(file.suggestedFilename(),'diagnosis-revised-'+version.slice(0,12)+'.json');
  assert.ok(data.observations.length>parent.observations.length);
  assert.equal(await p.isVisible('#revision-confirm'),true);
  assert.equal((await call('/api/runs')).data.runs.length,1);
  assert.deepEqual(requests,[]);
  assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
  await p.click('#revision-confirm');
  await p.waitForSelector('#result-overview[data-outcome="normal"]');
  const child=(await call((await p.getAttribute('#report-link','href'))!)).data;
  assert.equal(version,child.inputVersion);
  assert.ok(data.observations.length>child.observations.length);
  const clean=await freshProcess(t);
  assert.equal((await fetch(clean+'/api/runs/'+child.runId)).status,404);
  const next=await open(t,clean);
  await next.setInputFiles('#dataset-file',input(bytes));
  await next.click('#run-button:enabled');
  await next.waitForSelector('#report-link:visible');
  const after=await (await fetch(clean+await next.getAttribute('#report-link','href'))).json();
  assert.equal(after.inputVersion,version);
  assert.deepEqual(after.salesSummary,child.salesSummary);
  assert.equal(after.outcome,child.outcome);
  assert.equal(after.revision,undefined);
  assert.notEqual(after.runId,child.runId);
});
test('R193/195: a history review requires the matching original and cannot download on late read, edit or wrong data',async t=>{
  const {base,call,submit,finished,example}=await start(t);
  const original=(await call('/api/datasets/examples/weekday')).data;
  const run=await finished((await submit('history',original)).data.statusUrl);
  const p=await open(t,base);
  await p.click('[data-run-id="'+run.runId+'"]');
  await preview(p);
  const downloaded:string[]=[];
  p.on('download',file=>downloaded.push(file.suggestedFilename()));
  const choose=async(value:unknown)=>p.setInputFiles('#revision-original',input(value));
  const note=p.locator('#revision-copy-note');
  for(const [value,pattern] of [[example,/原版/],[run.report,/报告/],['{"a":1,"a":2}',/重复字段/],
    [Buffer.from([0x80]),/UTF-8/],[Buffer.alloc(1024*1024+1),/1 MiB/]] as const){
    await choose(value);await note.filter({hasText:pattern}).waitFor();
    assert.equal(await p.isEnabled('#revision-confirm'),true);
  }
  await p.evaluate(()=>{
    const text=File.prototype.text;
    File.prototype.text=async function(){
      await new Promise(resolve=>{(window as any).finishRead=resolve});
      File.prototype.text=text;
      return text.call(this);
    };
  });
  await choose(original);
  await p.waitForFunction(()=>!!(window as any).finishRead);
  await p.fill(day,'99');
  await p.evaluate(()=>(window as any).finishRead());
  assert.equal(await p.isVisible('#revision-confirm'),false);
  await p.click('#revision-preview');await p.waitForSelector('#revision-confirm');
  assert.deepEqual(downloaded,[]);
  const [file]=await Promise.all([p.waitForEvent('download'),choose(original)]);
  const saved=JSON.parse(await readFile(await file.path(),'utf8'));
  assert.ok(saved.observations.some(r=>r.source==='周末复核数据'&&r.value===99&&r.observedDate==='2026-01-31'));
  assert.equal(downloaded.length,1);
  assert.equal(await p.inputValue('#revision-original'),'');
  assert.doesNotMatch(await p.evaluate(()=>JSON.stringify([sessionStorage,localStorage])),/周末复核数据|private-previous/);
  assert.equal((await call('/api/runs')).data.runs.length,1);
});
