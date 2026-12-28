import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {engineBundle} from '../scripts/standalone/build.ts';
import {inspectInput,runDiagnosis} from '../scripts/standalone/engine.js';

const entry='scripts/standalone/engine.js';
const file=(path:string)=>readFile(path,'utf8');
test('L14: standalone engine includes all five runtime mechanisms once, no service helpers or runtime code evaluation',async()=>{
  const b=await engineBundle(entry),r=await engineBundle(entry);
  assert.deepEqual(b,r);
  assert.ok(b.files.length>20&&b.files.length<60);
  assert.equal(new Set(b.files).size,b.files.length);
  for(const name of ['executeTaskGraph','selectReportContext','createReadPlanner','rankCauses','verifyConclusion','sameSnapshot']){
    assert.equal(b.source.split('function '+name+'(').length,2,name);
  }
  assert.doesNotMatch(b.source,/\b(?:process|require|Buffer|fetch|eval|WebSocket|indexedDB|XMLHttpRequest|localStorage|sessionStorage)\b|node:|new Function\b|<\/script|\bdocument\.|queryFixtureMetric|diagnoseFixture|loadBusinessDataset|createHash/);
  assert.ok(Buffer.byteLength(b.source)<340_000);
  const api=runInNewContext(b.source,{setTimeout,clearTimeout,crypto,structuredClone,AbortController,AbortSignal,TextEncoder,TextDecoder,performance});
  for(const n of ['02','04','06']){
    const text=await file('data/mock-v1/files/examples/sample-'+n+'.json');
    const direct=await inspectInput(text),packet=await api.inspectInput(text);
    const clean=(v:unknown)=>JSON.parse(JSON.stringify(v));
    assert.deepEqual(clean(packet),clean(direct));
    const {runId,...received}=await api.runDiagnosis(packet,packet.inputVersion);
    const {runId:unused,...known}=await runDiagnosis(direct,direct.inputVersion);
    assert.deepEqual(clean(received),clean(known));
  }
});
test('L14: compiler rejects unknown paths, imports, missing exports, dependency cycles and executable text inserted into the page',async()=>{
  for(const bad of ['../src/agent/diagnose.ts','web/app.js','scripts/standalone/../other.ts','node:os'])await assert.rejects(engineBundle(bad));
  for(const prefix of [
    "import {readFile} from 'node:fs';","import {bad} from '../../src/runtime/input-format.ts';",
    "import {x} from './engine.js';","import x from './outside.js';",
    'const late=import("./a");','const x=fetch("/data");','const raw="</ScRiPt>";','const code=eval("1");'
  ]){
    await assert.rejects(engineBundle(entry,async p=>(p===entry?prefix+'\n':'')+await file(p)),prefix);
  }
  await assert.rejects(engineBundle(entry,async p=>(await file(p)).replace('function diagnoseFixture(','function renamed(')));
});
