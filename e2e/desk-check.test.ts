import test,{before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {chromium,type Browser} from 'playwright-core';
import {localTokenizer} from '../src/experiments/replay.ts';
import {createDesk} from '../scripts/followup/server.ts';
import {meter,packet} from '../scripts/desk-study/client.ts';
import {inspect} from '../scripts/desk-check.ts';

let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
async function server(t:TestContext){
  const folder=await mkdtemp(join(tmpdir(),'desk-health-'));
  const service=createDesk(folder,{contextTokenCounter:await localTokenizer()});
  t.after(async()=>{await service.shutdown();await rm(folder,{recursive:true,force:true})});
  service.listen(0,'127.0.0.1');await once(service,'listening');
  const address=service.address();assert.ok(address&&typeof address!=='string');
  const port=address.port,base='http://127.0.0.1:'+port;
  const api=async(path:string)=>(await fetch(base+path,{headers:{'X-Followup':'1'}})).json();
  return {base,port,dbPath:join(folder,'followup.sqlite'),api,stop:()=>service.shutdown()};
}
const cli=async(port:number,json=true)=>promisify(execFile)(process.execPath,['scripts/desk-check.ts',...(json?['--json']:[])],{
  env:{...process.env,PORT:String(port)},timeout:9000
});
test('F64,68: real lock with one retained report, no job, receipt or write changes, recovery after release',async t=>{
  const svc=await server(t),{api,dbPath,port}=svc;
  const run=await meter().diagnose(svc,await packet(),21);
  const snapshot=async()=>{
    const {counts,receipts,adapters}=await api('/api/operations');
    const {session,totals}=await api('/api/followup/stats');
    return {counts,receipts,calls:adapters.calls,written:session.written,totals,bytes:await readFile(dbPath)};
  };
  const first=await snapshot();
  const lock=new DatabaseSync(dbPath);
  lock.exec('BEGIN EXCLUSIVE');
  try{
    const result=await inspect(port);
    assert.equal(result.diagnosis,'ok');assert.equal(result.ledger.state,'busy');
    assert.equal(result.state,'unavailable');assert.equal(result.work.retained,1);
    await assert.rejects(cli(port),e=>{
      const {code,stdout}=e as any;assert.equal(code,2);assert.equal(JSON.parse(stdout).ledger.state,'busy');
      assert.ok(!stdout.includes(run.runId));return true;
    });
  }finally{lock.exec('ROLLBACK');lock.close()}
  const out=await cli(port);
  assert.equal(JSON.parse(out.stdout).state,'ok');
  assert.equal(JSON.parse(out.stdout).ledger.busy,2);
  assert.match((await cli(port,false)).stdout,/留存 1/);
  assert.deepEqual(await snapshot(),first);
});
test('F65: check loopback without following a redirect or logging raw HTML or caller details',async t=>{
  const hits:string[]=[];
  const svc=createServer((req,res)=>{
    hits.push(req.method+' '+req.url);
    if(req.url==='/api/followup/stats')res.writeHead(302,{location:'/private'});
    else res.writeHead(200,{'content-type':'text/html'});
    res.end('canary');
  });
  svc.listen(0,'127.0.0.1');await once(svc,'listening');t.after(()=>svc.close());
  const addr=svc.address();assert.ok(addr&&typeof addr!=='string');
  await assert.rejects(cli(addr.port),e=>{
    const {stdout,stderr,code}=e as any;
    assert.equal(code,2);assert.equal(JSON.parse(stdout).state,'unavailable');assert.doesNotMatch(stdout+stderr,/canary/);return true;
  });
  assert.deepEqual(hits.sort(),['GET /api/followup/stats','GET /api/health','GET /api/operations']);
});
async function context(t:TestContext,width=1200){
  const svc=await server(t);
  const ctx=await browser.newContext({reducedMotion:'reduce',viewport:{width,height:810},timezoneId:'Asia/Shanghai'});
  ctx.setDefaultTimeout(5000);
  const errors:string[]=[],sent:string[]=[];
  ctx.on('weberror',e=>errors.push(e.error().message));
  ctx.on('request',r=>{
    if(!r.url().startsWith(svc.base+'/'))errors.push('unexpected origin');
    if(r.method()==='POST')sent.push(new URL(r.url()).pathname);
  });
  t.after(async()=>{await ctx.close();assert.deepEqual(errors,[])});
  const p=await ctx.newPage();
  return {...svc,ctx,p,sent};
}
test('F60,69–70: visible partial outage on a narrow screen, keep the report then explicitly register just once',async t=>{
  const {p,ctx,base,sent,api}=await context(t,320);
  let n=0;
  await p.route('**/api/followup/stats',r=>{n++;return r.fulfill({status:503,json:{code:'STORAGE_UNAVAILABLE',sku:'canary'}})});
  await p.goto(base+'/#workbench');
  await p.locator('#ledger-alert').filter({hasText:'暂时无法读取'}).waitFor();
  assert.doesNotMatch(await p.innerText('body'),/canary/);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await p.selectOption('#demo-sample','02');await p.click('#demo-run');
  await p.waitForSelector('#result-download[href]');
  await p.waitForSelector('#ledger-register-hint:visible');
  assert.ok(n>=2);
  const get=p.waitForEvent('download');await p.click('#result-download');
  const path=await (await get).path();
  const doc=JSON.parse(await readFile(path,'utf8'));
  assert.equal(await p.getAttribute('#followup-register','href'),'/followup#run/'+doc.runId);
  assert.equal(sent.filter(k=>k.startsWith('/api/followup')).length,0);
  await p.unroute('**/api/followup/stats');
  await p.locator('#ledger-check').press('Enter');
  await p.locator('#ledger-alert').filter({hasText:'台账可读'}).waitFor();
  assert.ok(await p.locator('#ledger-check').evaluate(e=>e===document.activeElement));
  assert.ok(await p.isHidden('#ledger-register-hint'));
  await p.click('#run-identity>summary');
  assert.equal(await p.innerText('#run-identity-version'),doc.inputVersion);
  assert.match(await p.innerText('#api-status'),/诊断已连接/);
  await p.locator('#ledger-dismiss').press('Space');
  assert.ok(await p.isHidden('#ledger-alert'));
  const next=ctx.waitForEvent('page');await p.click('#followup-register');const ledger=await next;
  await ledger.waitForSelector('#editor[open] #save');
  await ledger.fill('#owner','甲');await ledger.fill('#note','核对缺货时段');await ledger.click('#save');
  await ledger.locator('#items').filter({hasText:'核对缺货时段'}).waitFor();
  assert.equal(sent.filter(k=>k==='/api/followup').length,1);
  assert.equal((await api('/api/followup')).items[0].source.inputVersion,doc.inputVersion);
  await p.bringToFront();await p.click('#operations>summary');
  await p.locator('#ledger-readout').filter({hasText:'未办结 1'}).waitFor();
  assert.equal(sent.filter(k=>k==='/api/followup').length,1);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
});
test('F61–62,66: open operations, stale count removed on partial failure, capacity is separate, no background write',async t=>{
  const {p,base,api,sent}=await context(t);
  const valid=await api('/api/followup/stats');
  let mode='ok',n=0;
  await p.route('**/api/followup/stats',r=>{
    n++;
    if(mode==='offline')return r.abort('internetdisconnected');
    if(mode==='busy')return r.fulfill({status:503,json:{code:'LEDGER_BUSY'}});
    const items=mode==='full'?500:mode==='wrong'?550:3;
    return r.fulfill({json:{...valid,totals:{items,events:items+2,closed:1}}});
  });
  await p.goto(base+'/#workbench');
  await p.waitForSelector('#ledger-readout[data-state=ok]',{state:'attached'});
  assert.equal(n,1);assert.ok(await p.isHidden('#ledger-alert'));
  await p.click('#operations>summary');
  await p.locator('#ledger-readout').filter({hasText:'未办结 2'}).waitFor();
  for(const [key,part] of [['busy','暂忙'],['offline','未连接'],['wrong','无法核实'],['full','已达上限']]){
    mode=key!;await p.locator('#operations-refresh').press('Enter');
    await p.locator('#ledger-alert').filter({hasText:part}).waitFor();
    assert.doesNotMatch(await p.innerText('#ledger-readout'),/未办结 2\D/);
  }
  await p.click('#operations>summary');await p.click('#operations>summary');
  assert.equal(await p.locator('#ledger-check').count(),1);assert.deepEqual(sent,[]);
});
