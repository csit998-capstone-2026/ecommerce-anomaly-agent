import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {chromium,type BrowserContext,type Page} from 'playwright-core';
import {createAppServer} from '../../src/server.ts';
import {localTokenizer} from '../../src/experiments/replay.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import type {BusinessDataset} from '../../src/data/json-tools.ts';
import {matchesTask} from '../../web/runtime-ui.js';
import {windowPlan,identify,sampleFor,sourceSet,stamp,rotate,type Mode} from './plan.ts';
import {analyze} from './review.ts';

const urlTime=()=>new Date().toISOString();
const storage='commerce-diagnosis-pending-v1';
const pending=(p:Page)=>p.evaluate(key=>JSON.parse(sessionStorage.getItem(key)??'[]'),storage);
type Ack={key:string;version:string;runId:string;statusUrl:string;reuse?:string};
type Call={path:string;key:string;intent:string};
async function openTab(context:BrowserContext,base:string,width:number){
  const p=await context.newPage();
  p.setDefaultTimeout(11000);await p.setViewportSize({width,height:810});
  const outgoing:Call[]=[],acks:Ack[]=[];
  let error=false;
  p.on('pageerror',()=>{error=true});
  p.on('request',r=>{
    if(!r.url().startsWith(base+'/')){error=true;return}
    if(r.method()!=='POST'||!r.url().startsWith(base+'/api/runs'))return;
    const path=r.url().slice(base.length);
    const key=r.headers()['idempotency-key']??'';
    let intent='';
    if(path==='/api/runs/receipt'){
      const body=r.postDataJSON();
      if(Object.keys(body).length!==1||Object.hasOwn(body,'key'))error=true;
      intent=body.intentVersion;
    }
    outgoing.push({path,key,intent});
  });
  await p.route('**/api/runs',async route=>{
    const r=route.request();
    if(r.method()!=='POST')return route.continue();
    try{
      const res=await route.fetch({maxRedirects:0,timeout:10000});
      const data=await res.json();
      const key=r.headers()['idempotency-key'];
      if(!key||r.headers()['x-run-policy']!=='reuse'||res.status()!==202||data.replayed!==false||
        data.statusUrl!=='/api/runs/'+data.runId||r.headers()['x-input-version']!==data.inputVersion)error=true;
      acks.push({key:key!,version:data.inputVersion,runId:data.runId,statusUrl:data.statusUrl,reuse:data.reuse});
      await res.dispose();
    }catch{error=true}
    await route.abort('failed');
  });
  await p.goto(base+'/#workbench');
  await p.waitForSelector('#dataset-file:enabled',{state:'attached'});
  function consistent(){assert.equal(error,false,'Browser request or page event failed')}
  async function load(data:BusinessDataset){
    assert.deepEqual(await pending(p),[]);
    outgoing.length=acks.length=0;
    const response=p.waitForResponse(r=>r.url()===base+'/api/datasets/validate'&&r.status()===200);
    await p.setInputFiles('#dataset-file',{name:'sample.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
    const check=await (await response).json();
    assert.equal(check.inputVersion,versionOf(data));
    await p.waitForSelector('#reuse-preference:visible');
    await p.waitForSelector('#run-button:enabled');
    assert.ok(await p.isChecked('#reuse-existing'));
    assert.equal(outgoing.length,0);
  }
  async function lost(data:BusinessDataset){
    await p.locator('#run-button').press('Enter');
    await p.waitForSelector('#pending-receipts:visible');
    await p.locator('#run-button').filter({hasText:'重试核对'}).waitFor();
    consistent();assert.equal(acks.length,1);assert.equal(outgoing.length,1);
    const a=acks[0]!;
    assert.equal(a.version,versionOf(data));
    assert.deepEqual(await pending(p),[[a.version,a.key]]);
    assert.ok(!(await p.innerText('body')).includes(a.key));
    assert.deepEqual(outgoing[0],{path:'/api/runs',key:a.key,intent:''});
    return a;
  }
  async function reconcile(expected:number){
    const a=acks[0]!;
    const count=outgoing.length;
    const response=p.waitForResponse(r=>r.url()===base+'/api/runs/receipt');
    const time=performance.now();
    await p.locator('#run-button').press('Enter');
    const res=await response;
    assert.equal(res.status(),expected);
    if(expected===200){
      const result=await res.json();
      assert.deepEqual([result.runId,result.intentVersion,result.status],[a.runId,a.version,'completed']);
      await p.locator('#report-link[href="'+a.statusUrl+'/report"]').waitFor();
      assert.deepEqual(await pending(p),[]);
    }else{
      assert.equal((await res.json()).code,expected===410?'KEY_EXPIRED':'UNKNOWN_RECEIPT');
      await p.locator('#run-error').filter({hasText:expected===410?'任务已不在':'无法确认'}).waitFor();
      await p.waitForSelector('#run-button:enabled');
      assert.deepEqual(await pending(p),[[a.version,a.key]]);
      assert.equal(await p.isVisible('#report-link'),false);
    }
    const ms=Math.round(performance.now()-time);
    assert.deepEqual(outgoing.slice(count),[{path:'/api/runs/receipt',key:a.key,intent:a.version}]);
    assert.ok(!(await p.innerText('body')).includes(a.key));
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    consistent();
    return {code:res.status(),ms};
  }
  async function stale(){
    const response=p.waitForResponse(r=>r.url()===base+acks[0]!.statusUrl&&r.request().method()==='GET');
    await p.locator('#run-refresh').press('Enter');
    const status=(await response).status();
    assert.equal(status,404);
    await p.locator('#run-error').filter({hasText:'已过期'}).waitFor();
    assert.ok(!await p.isVisible('#result-overview'));
    assert.equal(await p.getAttribute('#report-link','href'),null);
    assert.equal(await p.textContent('#visitor-sheet'),'');
    consistent();
    return status;
  }
  async function dismiss(){
    await p.locator('#find-receipt').press('Enter');
    await p.locator('#pending-receipts [aria-current=true] [data-ignore-receipt]').press('Enter');
    await p.locator('[data-confirm-ignore]').press('Enter');
    await p.waitForSelector('#pending-receipts',{state:'hidden'});
    assert.deepEqual(await pending(p),[]);
    consistent();
  }
  function done(n:number){consistent();assert.equal(acks.length,1);assert.equal(outgoing.length,n)}
  return {load,lost,reconcile,dismiss,stale,done,width};
}

function measurements(op:any){
  const {counts:c,adapters:a,capacity:cap,sharing:s,receipts:r,keys:k,integrity:i}=op;
  assert.equal(a.active+i.rejected+c.rejected+c.conflicts+c.expiredKeys+r.conflicts,0);
  assert.equal(i.checked,i.verified);
  assert.equal(cap.maxRecords,20);
  assert.equal(k.retained+k.protected+k.available,k.limit);
  return {accepted:c.accepted,completed:c.completed,retained:cap.retained,evictions:c.evictions,
    protected:k.protected,reclaimed:k.reclaimed,retainedKeys:k.retained,
    found:r.found,gone:r.gone,unknown:r.unknown,failed:c.failed,cancelled:c.cancelled,
    replayed:c.replayed,reads:c.reads,verified:i.verified,calls:a.calls,
    activeJoins:s.activeJoins,reportJoins:s.reportJoins};
}

function connect(base:string){
  async function api(path:string,data?:BusinessDataset){
    const res=await fetch(base+path,{method:data?'POST':'GET',body:data?JSON.stringify(data):undefined,
      headers:data?{'Content-Type':'application/json','Idempotency-Key':randomUUID(),'X-Input-Version':versionOf(data)}:{},
      signal:AbortSignal.timeout(10000),redirect:'error'});
    assert.equal(res.status,data?202:200);
    return res.json();
  }
  async function complete(issued:any,data:BusinessDataset){
    const version=versionOf(data);
    let task=await api(issued.statusUrl);
    for(let i=0;i<200&&['queued','running'].includes(task.status);i++){
      await wait(15);
      task=await api(issued.statusUrl);
    }
    assert.equal(task.status,'completed');
    assert.ok(matchesTask(issued.runId,task,version));
    assert.deepEqual(task.report.diagnosisCase,data.diagnosisCase);
    assert.equal(task.progress.reads,task.report.queriedMetrics.length);
    assert.equal(task.integrity.unresolved+task.integrity.rejected,0);
    const downloaded=await api(issued.statusUrl+'/report');
    assert.deepEqual(downloaded,task.report);
    return {reads:task.progress.reads as number,signature:stamp(downloaded)};
  }
  return {api,complete};
}

async function delayUntil(target:number){
  for(;;){
    const remaining=target-performance.now();
    if(remaining<=0)return;
    await wait(Math.ceil(remaining));
  }
}

export async function runWindows(mode:Mode,identity:string,emit:(e:any)=>Promise<void>){
  const plan=windowPlan(mode),bank=await sourceSet();
  assert.equal(stamp(await identify()),identity);
  const server=createAppServer({contextTokenCounter:await localTokenizer(),
    ...(mode!=='official'?{keyRetentionMs:plan.ttl}:{})});
  const browser=await chromium.launch();
  const events:any[]=[];
  const write=async(event:any)=>{
    analyze([...events,event],plan,identity,false);
    await emit(event);
    events.push(event);
  };
  let step='opening';
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port;
    const {api,complete}=connect(base);
    const context=await browser.newContext({reducedMotion:'reduce',timezoneId:'Asia/Shanghai'});
    const tabs=await Promise.all(rotate(0).widths.map(w=>openTab(context,base,w)));
    const first=await api('/api/operations');
    assert.equal(first.counts.accepted,0);assert.equal(first.keyRetentionMs,plan.ttl);
    assert.equal(first.capacity.maxRecords,plan.capacity);
    const snapshot=async()=>{
      const op=await api('/api/operations');
      assert.equal(op.startedAt,first.startedAt);
      return measurements(op);
    };
    const began=performance.now();
    const elapsed=()=>Math.floor(performance.now()-began);
    const pause=(due:number)=>delayUntil(began+due);
    await write({tag:'header',when:urlTime(),plan,identity,node:process.version,browser:browser.version()});
    for(let n=0;n<plan.rounds;n++){
      const due=n*plan.interval;
      const widths=rotate(n).widths;
      const [a,b,c]=widths.map(w=>tabs.find(t=>t.width===w)!);
      assert.ok(a&&b&&c);
      const inputs=Array.from({length:21},(_,i)=>sampleFor(bank,n,i));
      const versions=inputs.map(item=>versionOf(item));
      assert.equal(new Set(versions).size,21);
      const data=stamp(versions);
      step='opening';
      await pause(due);
      const start=elapsed(),when=urlTime();
      const initial=inputs[0]!,kept=inputs[1]!;
      await Promise.all([a.load(initial),b.load(initial),c.load(kept)]);
      const [x,y]=await Promise.all([a.lost(initial),b.lost(initial)]);
      assert.equal(x.runId,y.runId);
      assert.equal([x,y].filter(item=>['active','report'].includes(item.reuse??'')).length,1);
      const row=await complete(x,initial);
      const firstOpen=await a.reconcile(200);
      assert.equal((await complete(x,initial)).signature,row.signature);
      const z=await c.lost(kept);
      assert.equal(new Set([x.key,y.key,z.key]).size,3);
      const second=await complete(z,kept);
      const settled=elapsed();
      const countByTask=[row.reads,second.reads];
      const ids=new Set([x.runId,z.runId]);
      for(const item of inputs.slice(2)){
        const ack=await api('/api/runs',item);
        ids.add(ack.runId);
        countByTask.push((await complete(ack,item)).reads);
      }
      assert.equal(ids.size,21);
      const history=await api('/api/runs');
      assert.equal(history.count,20);
      assert.deepEqual(history.runs.map((r:any)=>r.inputVersion),versions.slice(1).reverse());
      const gone=await b.reconcile(410);
      const openCounts=await snapshot();
      await write({tag:step,n,start,when,settled,openEnd:elapsed(),data,countByTask,widths,
        codes:[firstOpen.code,gone.code],firstMs:firstOpen.ms,keptHash:second.signature,stats:openCounts});

      step='protected';
      await pause(due+plan.recheck);
      const protectedAt=elapsed(),at=urlTime();
      const again=await b.reconcile(410);
      const protectedCounts=await snapshot();
      await write({tag:step,n,when:at,protectedAt,protectedEnd:elapsed(),codes:[again.code],stats:protectedCounts});

      step='after';
      await pause(due+plan.recover);
      const lateAt=elapsed(),late=urlTime();
      const unknown=await b.reconcile(404);
      const active=await c.reconcile(200);
      const keptHash=(await complete(z,kept)).signature;
      assert.equal(keptHash,second.signature);
      const stale=await a.stale();
      await b.dismiss();
      a.done(2);b.done(4);c.done(2);
      const stats=await snapshot();
      await write({tag:step,n,when:late,lateAt,end:elapsed(),codes:[unknown.code,active.code,stale],
        keptMs:active.ms,keptHash,stats});
    }
    step='closing';
    assert.equal(identity,stamp(await identify()));
    await context.close();
    assert.equal((await server.shutdown()).drained,true);
    const footer={tag:'closed',identity,length:events.length-1,records:stamp(events.slice(1))};
    const summary=analyze([...events,footer],plan,identity,true);
    await write(footer);
    return summary;
  }catch(error){
    if(events.length&&events.at(-1)?.tag!=='closed'){
      await emit({tag:'stopped',length:events.length-1,step}).catch(()=>{});
    }
    throw error;
  }finally{
    try{await browser.close()}finally{await server.shutdown()}
  }
}
