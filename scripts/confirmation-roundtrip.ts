import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile,writeFile} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createAppServer} from '../src/server.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {applicationHash} from './browser-rehearsal.ts';
import {confirmationData,scenarios as catalog} from './confirmation.ts';
import {loadReference,predictionOf,predictionDigest} from './operator-roundtrip-reference.ts';
import {renderReview} from './confirmation-view.ts';

type Options={profiles:number; step:number; scenarios?: Array<typeof catalog[number]>; saveTo?:string};
type Event={id:string;scenario:string;profile:number;decision:string;matchedReference:boolean;
  reads:number;at:string;ms:number;predictionDigest:string};
export async function roundTrip({profiles,step,scenarios=[...catalog],saveTo}:Options) {
  assert.ok(Number.isInteger(profiles)&&profiles>0&&profiles<=24);
  assert.ok(Number.isInteger(step)&&step>=0&&step<=60000);
  const archive=await loadReference();
  const data=confirmationData();
  const html=await renderReview();
  const browser=await chromium.launch();
  const viewer=await browser.newPage({acceptDownloads:true});
  await viewer.context().setOffline(true);
  await viewer.setContent(html);
  const site=await browser.newPage({reducedMotion:'reduce'});
  const service=createAppServer({contextTokenCounter:await localTokenizer()});
  service.listen(0,'127.0.0.1');
  await once(service,'listening');
  const address=service.address();
  if (!address||typeof address==='string') throw Error('No local port');
  const origin='http://127.0.0.1:'+address.port;
  const result={purpose:'Recheck the approved operator decisions using files exported by the historical viewer. These are known regression cases.',synthetic:true,
    planned:profiles*scenarios.length,step,node:process.version,browser:browser.version(),
    startHash:await applicationHash(),finishHash:'',passed:0,matchedReference:0,
    events:[] as Event[],failures:[] as {id:string;message:string}[]};
  const persist=async()=>{if(saveTo)await writeFile(saveTo,JSON.stringify(result,null,2)+'\n');};
  const errors:string[]=[];
  for(const page of [viewer,site]){
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>{errors.push(e.message);});
  }
  const start=performance.now();
  let n=0;
  try {
    for(let profile=1;profile<=profiles;profile++) {
      await viewer.selectOption('#profile',String(profile));
      for(const scenario of scenarios){
        const pause=start+n*step-performance.now();
        if(pause>0)await wait(pause);
        n++;
        const at=new Date().toISOString(),begin=performance.now();
        const index=data.labels.findIndex(l=>l.profile===profile&&l.scenario===scenario);
        const id=data.labels[index].caseId;
        try{
          if(n===1||result.failures.length>0)await site.goto(origin+'/#workbench');
          await viewer.click('[data-scenario="'+scenario+'"]');
          const [download]=await Promise.all([viewer.waitForEvent('download'),viewer.click('#export')]);
          const raw=await readFile(await download.path());
          const name=download.suggestedFilename();
          await download.delete();
          assert.equal(name,id+'.json');
          const input=JSON.parse(raw.toString());
          assert.deepEqual(input,data.inputs[index]);
          const [pre]=await Promise.all([site.waitForResponse(origin+'/api/datasets/validate'),
            site.setInputFiles('#dataset-file',{name,mimeType:'application/json',buffer:raw})]);
          assert.equal(pre.status(),200);
          assert.equal((await pre.json()).valid,true);
          const [receipt]=await Promise.all([site.waitForResponse(r=>r.request().method()==='POST'&&
            r.url()===origin+'/api/runs'),site.click('#run-button')]);
          assert.equal(receipt.status(),202);
          assert.deepEqual(receipt.request().postDataJSON(),input);
          const {runId,statusUrl}=await receipt.json();
          await site.locator('#report-link[href="'+statusUrl+'/report"]').waitFor({state:'attached'});
          assert.equal(await site.innerText('#scope-sku'),input.diagnosisCase.skuId);
          const response=await site.request.get(origin+statusUrl+'/report');
          assert.equal(response.status(),200);
          const report=await response.json();
          assert.deepEqual(report.diagnosisCase,input.diagnosisCase);
          const prediction=predictionOf(report);
          const {decision}=prediction;
          assert.equal(archive.rows[index]!.label.caseId,id);
          assert.equal(report.runId,runId);
          assert.equal(report.inputVersion,(await pre.json()).inputVersion);
          assert.deepEqual(prediction,archive.rows[index]!.default);
          assert.equal(predictionDigest(prediction),archive.rows[index]!.digest);
          await site.click('#result-ask');
          const [chat]=await Promise.all([site.waitForResponse(origin+'/api/assistant/messages'),
            site.click('[data-question="主要证据有哪些？"]')]);
          assert.equal(chat.status(),200);
          assert.equal(chat.request().postDataJSON().runId,runId);
          const reply=await chat.json();
          assert.equal(reply.runId,report.runId);
          assert.equal(reply.inputVersion,report.inputVersion);
          assert.ok(reply.referenceIds.every((id:string)=>report.context.items.some((item:{id:string})=>id===item.id)));
          await site.waitForFunction(answer=>document.getElementById('assistant-messages')?.textContent?.includes(answer),reply.answer);
          await site.click('[data-view="workbench"]');
          assert.deepEqual(errors.splice(0),[]);
          const matchedReference=decision===data.labels[index].primary;
          result.events.push({id,scenario,profile,decision,matchedReference,reads:prediction.reads.length,predictionDigest:predictionDigest(prediction),
            at,ms:Math.round(performance.now()-begin)});
          result.passed++;
          if(matchedReference)result.matchedReference++;
        } catch(e) {
          result.failures.push({id,message:(e instanceof Error?e.message:String(e)).slice(0,260)});
        }
        await persist();
      }
    }
    result.finishHash=await applicationHash();
    await persist();
    return result;
  } finally {
    await browser.close();
    service.closeAllConnections();
    await new Promise<void>(resolve=>service.close(()=>resolve()));
  }
}
if(import.meta.main){
  const [count='1',interval='0',key]=process.argv.slice(2);
  if(key&&!/^[a-z0-9-]+$/.test(key))throw Error('Unsupported recording name');
  const r=await roundTrip({profiles:Number(count),step:Number(interval),saveTo:key?'eval/results/roundtrip-'+key+'.json':undefined});
  console.log({planned:r.planned,passed:r.passed,matchedReference:r.matchedReference,failures:r.failures.slice(0,3)});
  if(r.failures.length||r.startHash!==r.finishHash)process.exitCode=1;
}
