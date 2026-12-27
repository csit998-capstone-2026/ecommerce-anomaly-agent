import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {updateBundle} from '../scripts/local-update/build.ts';
import {buildSupplementPlan,applySupplement,changedSlots} from '../src/runtime/supplements.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {inspectInput,runDiagnosis} from '../scripts/standalone/engine.js';

const clean=(v:unknown)=>JSON.parse(JSON.stringify(v));
const file=(path:string)=>readFile(path,'utf8');
const sandbox={crypto,structuredClone,TextEncoder,TextDecoder};
test('L31–33: compile only the portable supplement methods and compare every identified and revised row with the server',async()=>{
  const code=await updateBundle();
  assert.equal(await updateBundle(),code);assert.ok(Buffer.byteLength(code)<80000);
  assert.doesNotMatch(code,/\b(?:Buffer|localStorage|require|indexedDB|eval|process|fetch|globalThis|XMLHttpRequest|WebSocket)\b|node:|new Function|<\/script|\.innerHTML/);
  const api=runInNewContext(code,sandbox);
  for(const name of ['data/rehearsal/gap','examples/two-price-gaps','data/rehearsal/weekday','data/mock-v1/files/examples/sample-04']){
    const x=await inspectInput(await file(name+'.json'));
    const r=await runDiagnosis(x,x.inputVersion);
    const p=buildSupplementPlan(r,x.inputVersion);
    assert.deepEqual(clean(api.buildSupplementPlan(clean(r),x.inputVersion)),p);
    assert.ok(p.total>=1);
    const rows=p.slots.slice(0,4).map(({observedDate,metric})=>({observedDate,metric,value:metric==='price'?12.95:0}));
    const form={source:'核查',fetchedAt:'2026-12-08T04:00:00Z',sourceUpdatedAt:'2026-12-08T03:00:00Z',entries:rows};
    const old=x.input.observations.find((o:any)=>o.metric===rows[0]!.metric&&o.observedDate===rows[0]!.observedDate);
    for(const body of [form,...(old?[{...form,source:old.source}]:[]),...(p.demo?[p.demo]:[])]){
      const fresh=applySupplement(x.input,p,body);
      const updated=clean(await api.applySupplement(clean(x.input),clean(p),clean(body)));
      assert.deepEqual(updated,fresh);
      assert.deepEqual(clean(api.changedSlots(p,body)),changedSlots(p,body));
      assert.equal(await api.browserVersion(updated),versionOf(fresh));
    }
    assert.equal(versionOf(x.input),x.inputVersion);
    for(const fields of [
      {source:''},{fetchedAt:'2023-10-10T00:00:00Z'},{entries:rows.concat(rows)},
      {entries:[{...rows[0],value:-1}]},{entries:[{...rows[0],observedDate:'2021-10-10'}]},
      {entries:[]},{override:true}
    ]){
      const body={...form,...fields};
      assert.throws(()=>applySupplement(x.input,p,body));
      await assert.rejects(api.applySupplement(clean(x.input),clean(p),clean(body)));
    }
  }
});
test('L33: dependency and browser adaptation are a closed list',async()=>{
  const s=await file('src/runtime/supplements.ts');
  for(const raw of [s.replace('hash(\'sha256\'','unregistered(\'sha256\''),s.replace('Buffer.byteLength','other.count'),
    s.replace('buildSupplementPlan','stray'),s+'\nimport {data} from "node:fs";',s+'\neval("never");',s+'\nfetch("file");'])
    await assert.rejects(updateBundle(raw));
});
