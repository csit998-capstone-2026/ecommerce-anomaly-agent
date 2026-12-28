import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile,writeFile} from 'node:fs/promises';
import {chromium,type Browser,type BrowserContext} from 'playwright-core';
import {createAppServer} from '../src/server.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {outcome} from './immutable/measure.ts';

const files={'02':'data/mock-v1/files/examples/sample-02.json','04':'data/mock-v1/files/examples/sample-04.json',
  reversal:'examples/market-reversal.json',occupant:'data/mock-v1/files/examples/sample-01.json'};
export const scenarios=['keep','cancel','queued'] as const;
const tray='commerce-diagnosis-pending-v1';
type Example=Exclude<keyof typeof files,'occupant'>;
const pathOf=(id:string)=>'/api/runs/'+id;

async function open(context:BrowserContext,base:string,file:string,width:number,drop:boolean){
  const page=await context.newPage();
  page.setDefaultTimeout(8500);
  await page.setViewportSize({width,height:800});
  const data=JSON.parse(await readFile(file,'utf8'));
  const version=versionOf(data);
  let errors=0;
  page.on('pageerror',()=>errors++);
  const posts:string[]=[];
  page.on('request',r=>{
    if(!r.url().startsWith(base+'/'))errors++;
    if(r.method()==='POST'&&r.url().startsWith(base+'/api/runs'))posts.push(new URL(r.url()).pathname);
  });
  await page.goto(base+'/#workbench');
  await page.waitForSelector('#dataset-file:enabled',{state:'attached'});
  await page.setInputFiles('#dataset-file',file);
  await page.waitForSelector('#reuse-preference:visible');
  await page.waitForSelector('#run-button:enabled');
  assert.ok(await page.isChecked('#reuse-existing'));
  const pending=()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'[]'),tray);
  let key='',id='';
  async function submit(alias=false){
    if(!drop)await page.uncheck('#reuse-existing');
    const request=Promise.withResolvers<{status:number;json:any;key:string;policy:string}>();
    await page.route('**/api/runs',async route=>{
      const req=route.request();
      if(req.method()!=='POST')return route.continue();
      try{
        const response=await route.fetch();
        const headers=req.headers();
        request.resolve({status:response.status(),json:await response.json(),key:headers['idempotency-key']!,
          policy:headers['x-run-policy']!});
        if(drop)await route.abort('failed');
        else await route.fulfill({response});
        await response.dispose();
      }catch(e){errors++;request.reject(e)}
    });
    await page.locator('#run-button').press('Enter');
    const reply=await within(request.promise,'submission');
    const r=reply.json;
    key=reply.key;id=r.runId;
    assert.ok(key&&id);
    assert.deepEqual([reply.status,reply.policy,r.replayed,r.inputVersion,r.reuse],
      [202,drop?'reuse':'fresh',false,version,alias?'active':undefined]);
    if(drop){
      await page.locator('#run-button').filter({hasText:'重试核对'}).waitFor();
      assert.deepEqual(await pending(),[[version,key]]);
    }else await page.waitForSelector('#run-cancel:visible');
    return {key,id};
  }
  async function recover(){
    const res=page.waitForResponse(r=>r.url()===base+'/api/runs/receipt');
    await page.locator('#run-button').press('Enter');
    const reply=await res,r=await reply.json(),req=reply.request();
    assert.deepEqual(req.postDataJSON(),{intentVersion:version});
    assert.deepEqual([reply.status(),req.headers()['idempotency-key'],r.runId,r.inputVersion,r.intentVersion],
      [200,key,id,version,version]);
    await page.locator('#reuse-note').filter({hasText:'已找回同一次提交'}).waitFor();
    await page.waitForSelector('#run-cancel:visible');
    if(await page.getAttribute('#run-identity','open')===null)await page.locator('#run-identity summary').press('Enter');
    assert.equal(await page.innerText('#run-identity-id'),id);
    assert.deepEqual(await pending(),[]);
    return r.status as string;
  }
  async function finish(cancelled:boolean,stops=0){
    if(cancelled){
      await page.locator('#run-status').filter({hasText:'已取消'}).waitFor();
      assert.equal(await page.isVisible('#report-link'),false);
    }else await page.locator('#report-link[href="'+pathOf(id)+'/report"]').waitFor();
    if(await page.getAttribute('#run-identity','open')===null)await page.locator('#run-identity summary').press('Enter');
    assert.equal(await page.innerText('#run-identity-id'),id);
    assert.equal(await page.innerText('#run-identity-version'),version);
    assert.deepEqual(posts,drop?['/api/runs','/api/runs/receipt',...Array(stops).fill(pathOf(id)+'/cancel')]:['/api/runs']);
    assert.ok(!(await page.innerText('body')).includes(key));
    assert.equal(errors,0);
  }
  return {page,submit,recover,finish,version};
}
async function within<T>(p:Promise<T>,event:string){
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([p,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Missing event: '+event)),8500);
    })]);
  }finally{clearTimeout(timer)}
}

export async function exercise(browser:Browser,example:Example,scenario:typeof scenarios[number]){
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const reads:string[][]=[];
  const server=createAppServer({maxConcurrent:1,contextTokenCounter:await localTokenizer(),
    snapshotProvider(input,version){
      const tools=createSnapshotReadTools(input,version);
      const log:string[]=[];
      const first=reads.push(log)===1;
      for(const {adapter} of tools.routing.routes){
        const original=adapter.queryMetric;
        adapter.queryMetric=async(metric,signal)=>{
          log.push(metric);
          const result=original(metric,signal);
          if(first&&metric==='units_sold'){
            entered.resolve();
            await release.promise; // Deliberately return late, even after cancellation.
          }
          return result;
        };
      }
      return tools;
    }});
  const context=await browser.newContext({reducedMotion:'reduce'});
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port;
    async function get(path:string,status=200){
      const r=await fetch(base+path,{signal:AbortSignal.timeout(5000),redirect:'error'});
      assert.equal(r.status,status);return r.json();
    }
    const queued=scenario==='queued',cancelled=scenario==='cancel';
    const [a,b,c]=await Promise.all([open(context,base,files[example],320,true),open(context,base,files[example],1360,true),
      open(context,base,files[queued?'occupant':example],768,false)]);
    let other=queued?await c.submit():undefined;
    if(queued)await within(entered.promise,'occupied by independent input');
    const x=await a.submit();
    await within(entered.promise,'entered sales read');
    const y=await b.submit(true);
    assert.equal(x.id,y.id);assert.notEqual(x.key,y.key);
    const receiptStates=await Promise.all([a.recover(),b.recover()]);
    assert.deepEqual(receiptStates,Array(2).fill(queued?'queued':'running'));
    const joined=await get(pathOf(x.id));
    assert.equal(joined.shared,true);
    assert.equal(joined.status,receiptStates[0]);
    other??=await c.submit();
    assert.notEqual(other.id,x.id);
    assert.equal(new Set([other.key,x.key,y.key]).size,3);
    const state=()=>get('/api/operations');
    const before=await state();
    assert.deepEqual([before.counts.accepted,before.receipts.found,before.sharing.activeJoins,before.sharing.retainedAliases,
      before.capacity.running,before.capacity.queued,reads.length],[2,2,1,1,1,1,1]);
    if(!queued){
      await a.page.click('#run-cancel');await a.page.waitForSelector('#shared-cancel:visible');
      const guard=await state();
      assert.deepEqual([guard.counts.cancelled,guard.sharing.guardedCancels],[0,1]);
      await a.page.click(cancelled?'#shared-stop':'#shared-keep');
      await a.page.waitForSelector('#shared-cancel',{state:'hidden'});
    }
    if(cancelled){
      await Promise.all([a.finish(true,2),b.finish(true)]);
      const {capacity,counts}=await state();
      assert.deepEqual([capacity.draining,capacity.running,capacity.queued,counts.cancelled,reads.length],[1,0,1,1,1]);
      assert.equal((await get(pathOf(other.id))).status,'queued');
    }
    release.resolve();
    await c.finish(false);
    await Promise.all([a.finish(cancelled,queued?0:cancelled?2:1),b.finish(cancelled)]);
    const verify=async(id:string,version:string,stop:boolean)=>{
      const status=await get(pathOf(id));
      assert.equal(status.inputVersion,version);
      if(stop){
        assert.equal(status.status,'cancelled');assert.equal(status.report,undefined);
        await get(pathOf(id)+'/report',409);
        return null;
      }
      const report=await get(pathOf(id)+'/report');
      assert.equal(status.status,'completed');assert.deepEqual(report,status.report);
      const {runId,...business}=report;
      assert.equal(runId,id);assert.equal(report.inputVersion,version);
      // Actual starts and completions have different order when one parallel path is held.
      const calls=reads[id===x.id?(queued?1:0):(queued?0:1)]!;
      assert.deepEqual(report.queriedMetrics.toSorted(),calls.toSorted());
      assert.deepEqual(report.trace.filter((e:any)=>e.kind==='tool_decision'&&e.decision==='execute').map((e:any)=>e.metric),calls);
      return outcome(business).view;
    };
    const signatures=[await verify(x.id,a.version,cancelled),await verify(other.id,c.version,false)];
    if(scenario==='keep')assert.equal(signatures[0],signatures[1]);
    if(queued)assert.notEqual(a.version,c.version);
    const end=await state();
    const {accepted,completed,cancelled:stops,replayed}=end.counts;
    const {activeJoins,reportJoins,guardedCancels}=end.sharing;
    const {peak,occupied,queued:waiting}=end.capacity;
    assert.deepEqual([accepted,completed,stops,replayed,end.counts.failed],[2,cancelled?1:2,+cancelled,0,0]);
    assert.deepEqual([activeJoins,reportJoins,guardedCancels,end.receipts.found],[1,0,+!queued,2]);
    assert.deepEqual([peak,occupied,waiting,reads.length,end.adapters.calls],[1,0,0,2,reads.flat().length]);
    return {example,scenario,version:a.version,receiptStates,counts:{accepted,completed,cancelled:stops,replayed},
      sharing:{activeJoins,reportJoins,guardedCancels},capacity:{peak,occupied,queued:waiting},reads,signatures};
  }finally{
    release.resolve();
    await Promise.all([context.close(),server.shutdown()]);
  }
}

if(import.meta.main){
  const mode=process.argv[2];
  assert.ok(['--record','--check','--demo'].includes(mode),'Use --demo, --check or --record');
  const output='eval/results/inflight-recovery.json';
  const browser=await chromium.launch();
  const rows=[];
  try{
    for(const example of ['02','04','reversal'] as const){
      for(const scenario of scenarios)rows.push(await exercise(browser,example,scenario));
      if(mode==='--demo')break;
    }
  }finally{await browser.close()}
  const bytes=JSON.stringify(rows,null,2)+'\n';
  if(mode==='--record')await writeFile(output,bytes,{flag:'wx'});
  if(mode==='--check')assert.equal(bytes,await readFile(output,'utf8'));
  console.table(rows.map(r=>({sample:r.example,path:r.scenario,recovered:r.receiptStates.length,joined:r.sharing.activeJoins,
    reads:r.reads.flat().length,completed:r.counts.completed,cancelled:r.counts.cancelled,peak:r.capacity.peak})));
}
