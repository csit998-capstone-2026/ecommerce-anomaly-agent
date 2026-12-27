import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {once} from 'node:events';
import {glob,writeFile,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createAppServer} from '../src/server.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';

export function rehearsalPlan() {
  const samples=['02','04','basket','uci','01','06','05','03'];
  const views=[[1280,720],[390,844],[1440,900],[1024,768]];
  return Array.from({length:160},(_,i)=>{
    const [width,height] = views[(Math.floor(i/40)+i)%views.length];
    return {sample:samples[i%samples.length],module:1+i%5,width,height};
  });
}
const baseDir=new URL('../',import.meta.url);
export async function applicationFiles(){
  const paths=['web/**/*.{html,js,css,json,csv}','data/rehearsal/*.json','data/uci-replay/example.json',
    'data/mock-v1/files/examples/*.json','docs/confirmation-view/template.html',
    'scripts/{operator-roundtrip-reference,confirmation,confirmation-view,confirmation-roundtrip,browser-rehearsal,endurance,check-rehearsal}.ts',
    'eval/results/{operator-reference,operator-regression,operator-index,operator-index-v2,operator-index-v3,operator-index-v4,operator-index-v5,operator-index-v6,operator-equivalence,operator-equivalence-v2,operator-equivalence-v3,operator-equivalence-v4,operator-equivalence-v5,confirmation-first}.json','package-lock.json'];
  const files=(await Array.fromAsync(glob(paths,{cwd:fileURLToPath(baseDir)}))).map(f=>f.replaceAll('\\','/'));
  assert.ok(files.includes('web/index.html')&&files.includes('eval/results/operator-reference.json'));
  return [...new Set(files)].sort();
}
export async function applicationHash() {
  const paths=await applicationFiles();
  const files=await Promise.all(paths.map(async name=>[name,hash('sha256',await readFile(new URL(name,baseDir)))]));
  return hash('sha256',JSON.stringify([(await sourceSnapshot()).sourceSha256,files]));
}

async function exercise(rounds:number,intervalMs:number,record?:string) {
  const plan=rehearsalPlan();
  assert.ok(Number.isInteger(rounds)&&rounds>=1&&rounds<=plan.length);
  assert.ok(Number.isInteger(intervalMs)&&intervalMs>=0&&intervalMs<=120000);
  const browser=await chromium.launch();
  const server=createAppServer({contextTokenCounter:await localTokenizer()});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  assert.ok(address&&typeof address!=='string');
  const base='http://127.0.0.1:'+address.port;
  const page=await browser.newPage({reducedMotion:'reduce'});
  page.setDefaultTimeout(8000);
  const result = {scope:'One isolated Chromium session. Repeated UI checks, not new observations.',
    planned:rounds, intervalMs, node:process.version, chromium:browser.version(), startHash:await applicationHash(),
    finishHash:'',startedAt:new Date().toISOString(),finishedAt:'', successes:0,
    failures:[] as {round:number; message:string}[], runs:[] as object[]};
  const recordProgress=async()=>{if(record) await writeFile(record,JSON.stringify(result,null,2)+'\n');};
  const fail=(message:string)=>result.failures.push({round:result.runs.length+1,message:message.slice(0,350)});
  page.on('pageerror',error=>{fail(error.message);});
  page.on('request',request=>{
    if(new URL(request.url()).origin!==base) fail('Unexpected nonlocal request');
  });
  const snapshots=new Map<string,string>();
  const start=performance.now();
  let reset=true;
  try {
    for(let n=0;n<rounds;n++) {
      const wait=start+n*intervalMs-performance.now();
      if(wait>0) await sleep(wait);
      const {sample,module,width,height}=plan[n];
      const begin=performance.now();
      const at=new Date().toISOString();
      const reload=reset||n%8===0;
      const before=result.failures.length;
      try {
        await page.setViewportSize({width,height});
        if(reload) {
          // Force a real document load. Hash-only navigation keeps old application state.
          await page.goto('about:blank');
          await page.goto(base+'/#workbench');
          reset=false;
        } else await page.click('[data-view="workbench"]');
        await page.selectOption('#demo-sample',sample);
        const inputResponse=page.waitForResponse(r=>r.request().method()==='GET'&&r.url().includes('/api/datasets/'));
        const receiptResponse=page.waitForResponse(r=>r.request().method()==='POST'&&r.url()===base+'/api/runs');
        const [input,receipt]=await Promise.all([inputResponse,receiptResponse,page.click('#demo-run')]);
        assert.equal(input.status(),200);
        assert.equal(receipt.status(),202);
        const raw=await input.json();
        const ticket=await receipt.json();
        await page.locator('#demo-feedback').filter({hasText:'示例诊断完成'}).waitFor();
        const link=await page.getAttribute('#report-link','href');
        assert.equal(link,ticket.statusUrl+'/report');
        assert.equal(await page.innerText('#scope-sku'),raw.diagnosisCase.skuId);
        const file=await page.request.get(base+link);
        assert.equal(file.status(),200);
        const report=await file.json();
        assert.deepEqual(report.diagnosisCase,raw.diagnosisCase);
        assert.equal(report.runId,ticket.runId);
        assert.equal(report.inputVersion,ticket.inputVersion);
        assert.equal(report.synthetic,sample!=='uci');
        assert.equal(report.tokenAccounting,'provided-counter');
        assert.ok(report.context.estimatedTokens<=report.contextBudgetTokens);
        const stable=hash('sha256',JSON.stringify([report.salesSummary,report.ranking,report.verification,report.queriedMetrics]));
        if(snapshots.has(sample))assert.equal(stable,snapshots.get(sample),'Changed diagnosis for repeated input');
        snapshots.set(sample,stable);
        assert.equal(await page.isVisible('#order-check'),sample==='basket');
        if(report.verification.status!=='supported')assert.match(await page.innerText('#kpi-grid'),/暂不归因/);
        await page.locator('#module-path button').nth(module-1).click();
        assert.ok((await page.innerText('#path-detail')).length>8);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'workbench overflow');
        await page.click('#result-ask');
        const question = ['主要证据有哪些？','还需要补查哪些数据？','销量下降了多少？','为什么销量下降？'][n%4];
        const [qa]=await Promise.all([
          page.waitForResponse(base+'/api/assistant/messages'),page.click('[data-question="'+question+'"]')
        ]);
        assert.equal(qa.request().postDataJSON().runId,ticket.runId);
        const answer=await qa.json();
        assert.equal(answer.mode,'local-report');
        assert.equal(answer.runId,report.runId);
        assert.equal(answer.inputVersion,report.inputVersion);
        assert.ok(answer.referenceIds.every((id:string)=>report.context.items.some((r:{id:string})=>r.id===id)));
        await page.waitForFunction(answer=>document.getElementById('assistant-messages')?.textContent?.includes(answer),answer.answer);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'chat overflow');
        await page.click('[data-view="experiments"]');
        await page.click('[data-mock-module="'+module+'"]');
        if(module===2)await page.selectOption('#replay-parameter',['32','96','1024'][Math.floor(n/5)%3]);
        if(module===3)await page.selectOption('#replay-parameter',Math.floor(n/5)%2?'approval':'stale');
        const [replay]=await Promise.all([
          page.waitForResponse(r=>r.url().startsWith(base+'/api/experiments/replay/'+module)),page.click('#replay-start')
        ]);
        assert.equal((await replay.json()).module,module);
        await page.locator('#replay-output .replay-pair').waitFor();
        if(n%8===0){
          await page.click('#extended-review summary');
          await page.locator('#extended-content [data-review="5"]').waitFor();
          assert.doesNotMatch(await page.innerText('#extended-content'),/旧版源码|不完整或版本不匹配/);
        }
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'experiment overflow');
      } catch(error) {
        fail(error instanceof Error?error.message:String(error));
        reset=true;
      }
      const passed=before===result.failures.length;
      if(passed)result.successes++;
      result.runs.push({n:n+1,...plan[n],at,reload,passed,elapsedMs:Math.round(performance.now()-begin)});
      await recordProgress();
    }
    result.finishHash=await applicationHash();
    result.finishedAt=new Date().toISOString();
    await recordProgress();
    console.log({tested:result.runs.length,passed:result.successes,failures:result.failures.slice(0,3),
      sameVersion:result.startHash===result.finishHash});
    if(result.failures.length||result.startHash!==result.finishHash)process.exitCode=1;
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
}
if(import.meta.main) {
  const [count='8',step='0',key]=process.argv.slice(2);
  if(key&&!/^[a-z0-9-]+$/.test(key))throw Error('Unsupported recording name');
  await exercise(Number(count),Number(step),key?'eval/results/browser-rehearsal-'+key+'.json':undefined);
}
