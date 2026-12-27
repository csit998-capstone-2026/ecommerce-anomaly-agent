import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {versionOf} from '../src/runtime/requests.ts';
import {buildDashboard} from '../src/server.ts';
import {createRunStore} from '../src/runtime/run-store.ts';
import {buildDatasetValidationSummary} from '../src/runtime/intake.ts';
import {readPrior} from '../scripts/recheck/files.js';
import {inspectInput,sheetScopes,sheetPreview,prepareSheet,runDiagnosis} from '../scripts/standalone/engine.js';

const file=(name:string)=>readFile(name,'utf8');
const sample=(name:string)=>file('data/mock-v1/files/examples/sample-'+name+'.json');
const sameWire=(v:unknown)=>JSON.parse(JSON.stringify(v));
async function inStore(input:any){
  const store=createRunStore(buildDashboard);
  const {runId}=store.submit(input);
  for(let i=0;i<200;i++){
    const r=store.get(runId);
    if(r?.finishedAt){
      assert.equal(r.status,'completed');return sameWire(r.report);
    }
    await wait(10);
  }
  assert.fail('service did not finish');
}
test('L06/L07/L16/L18: the default local engine agrees with the HTTP run store on all published business fields',async()=>{
  const outcomes=new Set(),reads=new Set();
  for(const raw of [...await Promise.all(['01','02','03','04','05','06'].map(sample)),
    ...await Promise.all(['market-reversal','two-price-gaps','synthetic-stockout'].map(k=>file('examples/'+k+'.json')))]){
    const x=await inspectInput(raw);
    const initial=JSON.parse(raw);
    assert.deepEqual(x.input,initial);
    assert.equal(x.inputVersion,versionOf(initial));
    assert.deepEqual(x.summary,buildDatasetValidationSummary(initial));
    const events:any[]=[];
    const r=await runDiagnosis(x,x.inputVersion,undefined,(e:any)=>events.push(e));
    const ref=await inStore(initial);
    assert.match(r.runId,/^run-[0-9a-f-]{36}$/);assert.notEqual(r.runId,ref.runId);
    assert.equal(r.localEdition,'single-file-v1');
    assert.deepEqual(sameWire(events),ref.trace);
    const {localEdition,runId,...actual}=sameWire(r);
    const {runId:unused,...expected}=ref;
    assert.deepEqual(actual,expected);
    assert.equal(r.tokenAccounting,'heuristic');
    const again=await runDiagnosis(x,x.inputVersion);
    assert.notEqual(again.runId,r.runId);
    assert.deepEqual(again.ranking,r.ranking);
    assert.deepEqual(x.input,initial);
    outcomes.add(r.outcome);reads.add(r.queriedMetrics.length);
  }
  assert.ok(outcomes.has('investigate')&&outcomes.has('uncertain')&&reads.size>1);
});
test('L02–L04: echo files, extra columns, excessive size, duplicates and unreconciled daily units fail before execution',async()=>{
  const text=await sample('02'),obj=JSON.parse(text);
  for(const raw of ['',text.slice(1),' '.repeat(1024*1024+1),'{'+text.slice(1).replace('"observations"','"observations":[],"observations"'),
    JSON.stringify({...obj,phone:'private'}),JSON.stringify({...obj,observations:[...obj.observations,...obj.observations]})])
    await assert.rejects(inspectInput(raw));
  const x=await inspectInput(text);
  const out=await runDiagnosis(x,x.inputVersion);
  await assert.rejects(inspectInput(JSON.stringify(out)),/报告/);
  await assert.rejects(inspectInput(await file('examples/saved-round.json')),/巡检/);
  await assert.rejects(inspectInput(JSON.stringify({sensitive:'PRIVATE'})),e=>!String(e).includes('PRIVATE'));
  const without={diagnosisCase:obj.diagnosisCase,observations:obj.observations};
  const z=await inspectInput(JSON.stringify(without));
  const r=await runDiagnosis(z,z.inputVersion);
  assert.equal(r.synthetic,null);assert.equal(r.provenance,'unverified-user-json');
  assert.deepEqual(r.sourceDeclaration,{synthetic:null,provenance:null,authenticated:false});
});
test('L06/L15: wrong preview, modified snapshot, cancellation and observable trace have no authority to publish another input',async()=>{
  const a=await inspectInput(await sample('02')),b=await inspectInput(await sample('04'));
  const touched=structuredClone(a);touched.input.observations.pop();
  for(const [packet,version] of [[a,b.inputVersion],[b,''],[touched,a.inputVersion]]){
    let called=false;
    await assert.rejects(runDiagnosis(packet,version,undefined,()=>{called=true}),/预检|版本/);
    assert.equal(called,false);
  }
  const cancel=new AbortController();
  await assert.rejects(runDiagnosis(a,a.inputVersion,cancel.signal,()=>cancel.abort()),e=>e instanceof Error&&e.name==='AbortError');
  const v=await runDiagnosis(a,a.inputVersion,undefined,(event:any)=>{event.kind='made-up'});
  assert.ok(v.trace.every((e:any)=>e.kind!=='made-up'));
  const racing=structuredClone(a);
  const promise=runDiagnosis(racing,racing.inputVersion);
  racing.input.observations.length=0;
  assert.deepEqual((await promise).observations,v.observations);
});
test('L02/L03: multi-item daily CSV is scoped to the confirmed product and dates and the saved report works in post-review',async()=>{
  const raw=await file('examples/store-round.csv');
  const items=sheetScopes(raw);assert.equal(items.length,8);
  const chosen=items[1],preview=sheetPreview(raw,chosen);
  assert.equal(preview.skuId,'保温壶-02');assert.equal(preview.suggestion.excluded,0);
  const options={...preview.suggestion,scope:chosen,storeId:chosen.storeId,skuId:chosen.skuId,
    sourceName:'合成演练',synthetic:true,updated:'2026-02-16T12:00',fetched:'2026-02-16T12:05'};
  const packet=await prepareSheet(raw,options);
  assert.ok(packet.input.observations.every((x:any)=>x.skuId===chosen.skuId&&x.storeId===chosen.storeId));
  assert.equal(packet.input.observations.length,84);assert.equal(packet.inputVersion,versionOf(packet.input));
  assert.equal(packet.inputVersion,(await prepareSheet(raw.replaceAll('晨光杯-01','不需此商品'),options)).inputVersion);
  const report=await runDiagnosis(packet,packet.inputVersion);
  const ref=readPrior(JSON.stringify(report));
  assert.equal(ref.total,420n);assert.equal(ref.recent,322n);
  const {localEdition,runId,...rest}=sameWire(report);
  const {runId:unused,...ref2}=await inStore(packet.input);
  assert.deepEqual(rest,ref2);
  for(const change of [{scope:items[0]},{sourceName:''},{fetched:''},{updated:'2026-02-19T12:04'},{synthetic:'true'}])
    await assert.rejects(prepareSheet(raw,{...options,...change}));
  const tiny='日期,成交件数\n2026-02-01,5\n2026-02-08,0\n';
  const t=sheetScopes(tiny)[0],p=sheetPreview(tiny,t);
  assert.equal(p.suggestion,null);
  const short=await prepareSheet(tiny,{...options,scope:t,storeId:'店001',skuId:'0003'});
  assert.equal(short.input.diagnosisCase.skuId,'0003');
  assert.equal(short.summary.readiness.level,'incomparable');
  const diag=await runDiagnosis(short,short.inputVersion);
  assert.equal(diag.outcome,'incomparable');assert.equal(diag.salesSummary.changeRatio,null);
  assert.ok(short.input.observations.some((x:any)=>x.status==='ok'&&x.value===0));
  assert.ok(short.input.observations.some((x:any)=>x.status==='missing'&&x.value===null));
});
