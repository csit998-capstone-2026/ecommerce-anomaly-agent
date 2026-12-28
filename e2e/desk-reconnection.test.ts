import {test,before,after,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {copyFile,mkdtemp,mkdir,rm,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,type Browser} from 'playwright-core';
import {createDesk} from '../scripts/followup/server.ts';
import {inspect,describe} from '../scripts/desk-check.ts';

let chromiumBrowser:Browser;
before(async()=>{chromiumBrowser=await chromium.launch()});
after(async()=>{await chromiumBrowser.close()});
async function setup(t:TestContext){
  const root=await mkdtemp(join(tmpdir(),'handle-check-'));
  const folder=join(root,'mounted'),disconnected=join(root,'offline');
  const handles:DatabaseSync[]=[];
  const service=createDesk(folder,{},(path:string)=>{
    const db=new DatabaseSync(path);handles.push(db);return db;
  });
  t.after(async()=>{await service.shutdown();await rm(root,{recursive:true,force:true})});
  service.listen(0,'127.0.0.1');await once(service,'listening');
  const a=service.address();assert.ok(a&&typeof a==='object');
  const port=a.port,base='http://127.0.0.1:'+port;
  const call=async(path:string,body?:unknown,key?:string)=>{
    const r=await fetch(base+path,{headers:{'X-Followup':'1','Content-Type':'application/json',
      ...(key?{'Idempotency-Key':key}:{})},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
    return {data:await r.json(),status:r.status};
  };
  const disconnect=()=>rename(folder,disconnected);
  const restore=()=>rename(disconnected,folder);
  return {base,folder,port,disconnected,call,handles,disconnect,restore};
}
test('F120–125: active task stays in memory through a revoked handle, missing media and same-name replacement',async t=>{
  const {base,port,folder,disconnected,handles,call,disconnect,restore}=await setup(t);
  const input=(await call('/api/datasets/samples/02')).data;
  const task=(await call('/api/runs',input,randomUUID())).data;
  const report='/api/runs/'+task.runId+'/report';
  let original=await call(report);
  for(let i=0;i<100&&original.status!==200;i++){
    await new Promise(resolve=>setTimeout(resolve,10));
    original=await call(report);
  }
  assert.equal(original.status,200);
  const form={owner:'保留',note:'核实后再办结',due:null,runId:task.runId,inputVersion:original.data.inputVersion};
  const key=randomUUID();
  assert.equal(handles.length,1);handles[0]!.close();
  const batch=await Promise.all(Array.from({length:8},()=>call('/api/followup/stats')));
  assert.ok(batch.every(r=>r.status===200&&r.data.session.reopened===1&&r.data.session.retriedReads===1));
  await disconnect();
  assert.equal((await call('/api/followup',form,key)).status,503);
  assert.deepEqual(await call(report),original);
  const missing=await inspect(port);assert.equal(missing.ledger.state,'storage');
  await mkdir(folder,{mode:0o700});
  await copyFile(join(disconnected,'followup.sqlite'),join(folder,'followup.sqlite'));
  const different=await inspect(port);
  assert.equal(different.ledger.state,'changed');assert.match(describe(different),/原台账/);
  assert.ok(!JSON.stringify(different).includes(folder));
  await rename(folder,folder+'-foreign');await restore();
  const receipt='/api/followup/receipt';
  assert.equal((await call(receipt,{},key)).status,404);
  const saved=await call('/api/followup',form,key);
  assert.equal(saved.status,201);
  const responses=await Promise.all(Array.from({length:12},()=>call('/api/followup',form,key)));
  assert.ok(responses.every(x=>x.status===200&&x.data.id===saved.data.id));
  const check=await inspect(port);
  assert.equal(check.work.retained,1);assert.equal(check.ledger.events,1);
  assert.equal(check.ledger.reopened,2);
  assert.match(describe(check),/重新连接 2 次/);
  const p=await chromiumBrowser.newPage({viewport:{width:320,height:778}});
  t.after(()=>p.close());
  await p.goto(base+'/#workbench');await p.click('#operations summary');
  await p.locator('#ledger-readout').filter({hasText:'重新连接 2 次'}).waitFor({timeout:5000});
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  assert.deepEqual(await call(report),original);
});

for(const side of ['before','after'])test('F123/F124: browser saves '+side+' real commit failure, recovers by original receipt only',async t=>{
  const {handles,base,call}=await setup(t);
  const ctx=await chromiumBrowser.newContext({viewport:{width:375,height:819},reducedMotion:'reduce'});
  const p=await ctx.newPage(),errors:string[]=[];
  ctx.setDefaultTimeout(6500);ctx.on('weberror',e=>errors.push(e.error().message));
  t.after(async()=>{await ctx.close();assert.deepEqual(errors,[])});
  await p.goto(base+'/#workbench');
  await p.selectOption('#demo-sample','02');await p.click('#demo-run');
  await p.waitForSelector('#followup-register[href*="#run/"]');
  const dest=(await p.getAttribute('#followup-register','href'))!;
  const tab=await ctx.newPage();
  await tab.goto(base+dest);await tab.fill('#owner','小周');await tab.fill('#note','核对转化与价格');
  const posts:{key:string;url:string}[]=[];
  tab.on('request',r=>{if(r.method()==='POST')posts.push({key:r.headers()['idempotency-key']!,url:r.url().slice(base.length)})});
  const current=handles[0]!;assert.ok(current);
  let write=false,affected=0;
  const exec=current.exec.bind(current);
  current.exec=(sql:string)=>{
    if(sql==='BEGIN IMMEDIATE')write=true;
    if(sql==='COMMIT'&&write){
      write=false;affected++;
      if(side==='after')exec(sql);
      throw Error('synthetic storage break');
    }
    exec(sql);
  };
  await tab.click('#save');await tab.waitForSelector('#resolve-save:visible');
  assert.equal(affected,1);assert.equal(await tab.inputValue('#note'),'核对转化与价格');
  assert.equal((await call('/api/followup')).data.count,side==='after'?1:0);
  assert.equal(posts.length,1);
  await tab.click('#resolve-save');
  if(side==='before'){
    await tab.waitForSelector('#repeat:visible');assert.equal(posts.length,2);
    await tab.click('#repeat');
  }
  await tab.locator('#edition').filter({hasText:'第 1 版'}).waitFor();
  const v=(await call('/api/followup/stats')).data;
  assert.equal(v.session.uncertain,1);assert.equal(v.session.reopened,1);
  assert.equal(v.totals.events,1);assert.equal(v.totals.items,1);
  assert.deepEqual(posts.map(x=>x.url),['/api/followup','/api/followup/receipt',...(side==='before'?['/api/followup']:[])]);
  assert.ok(posts[0]!.key&&posts.every(x=>x.key===posts[0]!.key));
  await tab.click('#dismiss');await tab.click('#monitor summary');
  await tab.locator('#runtime').filter({hasText:'重新连接 1 次'}).waitFor();
  assert.match(await tab.innerText('#runtime'),/提交时中断 1 次/);
  assert.ok(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
});
