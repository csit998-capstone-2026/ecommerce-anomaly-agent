import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {stockWorker} from '../scripts/stock-order/worker.ts';
import {workerSource} from '../scripts/standalone-site.ts';
import {updateBundle} from '../scripts/local-update/build.ts';
import {lesson} from '../scripts/local-update/lesson.ts';
import {runDiagnosis} from '../scripts/standalone/engine.js';
import {reopen} from '../scripts/standalone/report.js';
import {buildSupplementPlan} from '../src/runtime/supplements.ts';
import {fileText} from '../src/runtime/input-format.ts';
import {businessOutcome} from '../src/runtime/business-state.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {reviewStock} from '../scripts/stock-order/branches.js';

const entry=await readFile('scripts/standalone/worker.js','utf8');
const core=(await workerSource()).slice(0,-entry.length);
const common='const revisionAPI='+await updateBundle()+';\n';

test('I17 the extra stock worker shares the verified agent and replays only a current report',async()=>{
  const bridge=await stockWorker(core,common,entry);
  const {cut,expose,controller}=bridge;
  assert.ok(cut>core.length-100&&cut<core.length);
  assert.ok(Buffer.byteLength(controller+expose)<7500);
  const blob=core.slice(0,cut)+expose+common+controller;
  assert.doesNotMatch(blob,/\b(?:localStorage|require|eval|fetch|process|WebSocket|XMLHttpRequest|sessionStorage|globalThis)\b|node:|new Function|<\/script|\.innerHTML/);
  const {input,version}=lesson(),r=await runDiagnosis({input,inputVersion:version},version);
  let receive:Function|undefined,reply:any;
  const self={postMessage:(m:any)=>reply=m,
    addEventListener:(name:string,fn:Function)=>{assert.equal(name,'message');receive=fn}};
  runInNewContext(blob,{self,structuredClone,TextEncoder,TextDecoder,crypto,performance,AbortController,clearTimeout,setTimeout});
  const action={type:'stock',inputVersion:version,runId:r.runId,slots:buildSupplementPlan(r,version).slots,
    report:new Blob([JSON.stringify(r)])};
  await receive!({data:{seq:41,action}});
  assert.equal(reply.seq,41);
  const direct=await reviewStock({fileText,reopen,businessOutcome,diagnoseWithTools,buildSupplementPlan},action);
  assert.deepEqual(structuredClone(reply.data),direct);
  await receive!({data:{seq:42,action:{...action,runId:'stale'}}});
  assert.ok(reply.error&&!reply.data);
  assert.equal(reply.seq,42);
  assert.deepEqual(bridge,await stockWorker(core,common,entry));
});
test('I17 reject boundaries changed in the worker, delivery script or shared portion',async()=>{
  for(const variant of [core+' ',core.replace('businessOutcome','tmp'),core.replace('reopen','other')])
    await assert.rejects(()=>stockWorker(variant,common,entry));
  await assert.rejects(()=>stockWorker(core,common+'fetch("x");',entry));
  await assert.rejects(()=>stockWorker(core,common,'bad\n'+entry));
});
