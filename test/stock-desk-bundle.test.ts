import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {inventoryWorker,deskModule} from '../scripts/stock-desk/bundle.ts';
import {compileModule} from '../scripts/direction-display.ts';
import {readFile} from 'node:fs/promises';
import {lesson} from '../scripts/local-update/lesson.ts';
import {runDiagnosis} from '../scripts/standalone/engine.js';
import {buildSupplementPlan} from '../src/runtime/supplements.ts';

test('I26 scoped worker replies for the active report only, with the matching native field layout',async()=>{
  const src=await inventoryWorker();
  assert.ok(Buffer.byteLength(src)<355000);
  assert.doesNotMatch(src,/\b(?:fetch|require|localStorage|sessionStorage|eval|document|indexedDB|Buffer|process|WebSocket)\b|node:|<\/script/);
  const {input,version,csv}=lesson(),report=await runDiagnosis({input,inputVersion:version},version);
  const plan=buildSupplementPlan(report,version);
  const {runId,outcome,diagnosisCase:d}=report;
  let receive:any,reply:any;
  const self={addEventListener:(_event:string,fn:any)=>receive=fn,postMessage:(m:any)=>reply=m};
  runInNewContext(src,{self,TextEncoder,TextDecoder,performance,crypto,structuredClone,setTimeout,clearTimeout,AbortController,Blob});
  const blob=(v:any)=>new Blob([JSON.stringify(v)]);
  const job={runId,outcome,inputVersion:version,status:'completed',report,supplementPlan:plan};
  const scope={id:runId,version,href:'/api/runs/'+runId+'/report',store:d.storeId,sku:d.skuId,
    outcome,before:d.baselineWindow,after:d.anomalyWindow};
  const send=(change:any)=>receive({data:{seq:42,action:{fields:plan.slots,scope,job:blob(job),...change}}});
  await send({type:'sheet',sheet:new Blob([csv])});
  assert.equal(reply.seq,42);assert.equal(reply.data?.selected?.length,6,reply.error);
  await send({type:'verify',job:blob({...job,successorRunId:'new'})});
  assert.ok(!reply.data);assert.match(reply.error,/后续复核/);
  await send({type:'stock'});assert.equal(reply.data?.actions?.length,64,reply.error);
  assert.equal(reply.data.actions[0],'read:promotion_active');
});
test('I26 the generated live desk uses the same code as the study and has no posting entry point',async()=>{
  const stock=await deskModule();
  assert.match(stock,/stock-toggle/);
  assert.ok(Buffer.byteLength(stock)<430000);
  assert.doesNotMatch(stock,/\.innerHTML|method:\s*['"]POST|XMLHttpRequest|localStorage|sessionStorage|\beval\s*\(/);
  for(const source of ['tree.js','branches.js']){
    const row=(await readFile('scripts/stock-order/'+source,'utf8')).replace(/^export /gm,'').trim();
    assert.ok(stock.includes(row)||stock.includes(JSON.stringify(row).replaceAll('<','\\u003c').slice(1,-1)));
  }
  const code=await compileModule();
  assert.ok(code.includes(stock));assert.equal(code,await readFile('scripts/followup/ui/bridge.js','utf8'));
});
