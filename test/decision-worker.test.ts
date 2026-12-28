import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readFile} from 'node:fs/promises';
import {workerSource} from '../scripts/standalone-site.ts';
import {inventoryWorker} from '../scripts/stock-desk/bundle.ts';
import {walkWorker} from '../scripts/decision-replay/bundle.ts';
import {workerParts} from '../scripts/standalone/parts.ts';
import {inspectInput,runDiagnosis} from '../scripts/standalone/engine.js';

const file=(s:string)=>readFile(s,'utf8');
const entry=await file('scripts/standalone/worker.js');
const core=(await workerSource()).slice(0,-entry.length);
function start(src:string){
  let receive:any,latest:any,n=0;
  const self={addEventListener:(event:string,fn:any)=>{assert.equal(event,'message');receive=fn},
    postMessage:(m:any)=>latest=m};
  runInNewContext(src,{self,TextEncoder,TextDecoder,performance,crypto,structuredClone,setTimeout,clearTimeout,AbortController,Blob});
  return async(action:any)=>{
    latest=undefined;await receive({data:{seq:++n,action}});assert.equal(latest.seq,n);
    return structuredClone(latest);
  };
}
test('D06/D08 reject shifted core, repeated imports or exports outside the immutable session',async()=>{
  const members=[['src/algorithms/ranking.ts','rankCauses']] as const;
  const normal=await workerParts(core,entry,members);
  assert.match(normal.expose,/rankCauses:part\d+\.rankCauses/);
  for(const set of [[],[...members,...members],[['web/app.js','run']],[['src/agent/diagnose.ts','TOOL']],
    [['src/agent/diagnose.ts','diagnoseWithTools()']]] as const)await assert.rejects(workerParts(core,entry,set));
  await assert.rejects(workerParts(core+' ',entry,members));
  await assert.rejects(workerParts(core,entry+' ',members));
});
test('D01/D05–08 both actual workers reconstruct the same rounds and refuse a different product, version or decision',async()=>{
  const {cut,expose,controller}=await walkWorker(core,entry);
  assert.ok(cut<core.length&&Buffer.byteLength(controller+expose)<12000);
  const local=core.slice(0,cut)+expose+controller;
  const online=await inventoryWorker();
  for(const src of [local,online]){
    assert.doesNotMatch(src,/\b(?:WebSocket|XMLHttpRequest|document|localStorage|sessionStorage|require|fetch|eval|Buffer|process)\b|node:|<\/script/);
    assert.equal(src.split('function diagnoseWithTools(').length,2);
    assert.equal(src.split('function walkReport(').length,2);
  }
  const packet=await inspectInput(await file('data/mock-v1/files/examples/sample-02.json'));
  const r=await runDiagnosis(packet,packet.inputVersion);
  const {runId,inputVersion,outcome,diagnosisCase:d}=r;
  const scope={store:d.storeId,sku:d.skuId,before:d.baselineWindow,after:d.anomalyWindow,outcome};
  const action={type:'walk',runId,inputVersion,scope,file:new Blob([JSON.stringify(r)])};
  const a=start(local),b=start(online);
  const res=await a(action);
  assert.equal(res.data?.rounds.length,2,res.error);
  assert.equal(res.data?.totals.estimate,73);
  assert.deepEqual(await b(action),res);
  r.trace[1].route.cost++;
  for(const changes of [{runId:'run-other'}, {scope:{...scope,sku:'x'}}, {scope:{...scope,store:'x'}},
    {scope:{...scope,outcome:'normal'}}, {scope:{...scope,after:d.baselineWindow}},
    {file:new Blob([JSON.stringify(r)])},{file:new Blob(['bad'])}]){
    const x=await a({...action,...changes});
    assert.match(x.error,/复算/);assert.ok(!x.data);
    assert.deepEqual(x,await b({...action,...changes}));
  }
});
