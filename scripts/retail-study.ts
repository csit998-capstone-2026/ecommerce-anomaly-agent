import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {auditFile} from './retail/handoff.ts';
import {fileURLToPath} from 'node:url';
import {readFile,writeFile} from 'node:fs/promises';
import {dataset,loadAggregates} from '../eval/uci-replay.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {evaluateSales} from '../src/algorithms/sales-screen.ts';
import {reference} from './recheck/sales.js';
import {states,phases,type Phase} from './retail/case.ts';
import {gradeGrid,choose,type Parameter} from './retail/grade.ts';
import {groups,include,buckets,conclude,finalize,seal} from './retail/plan.ts';
import {series,stores,archive} from './retail/read.ts';
import {exercise} from './retail/http.ts';

const label='retail-follow-up-v1';
const path=(phase:Phase)=>'eval/results/retail-'+(phase==='development'?'calibration':phase)+'.json';
type Bucket=ReturnType<typeof buckets>;
type Lock={digest:string;parameter:Parameter};
const hex=/^[a-f0-9]{64}$/;
export async function stamp(legacy=false){
  const sources=['specs/007-sales-review/experiment.md','specs/007-sales-review/spec.md','specs/007-sales-review/design.md',
    'scripts/retail-study.ts','package-lock.json','web/daily-csv.js','scripts/recheck/sales.js','scripts/recheck/files.js',
    'scripts/direction/artifact.js','scripts/direction/signal.js','data/uci-replay/manifest.json','data/uci-replay/daily.csv',
    ...['audit.py','extract.py','case.ts','grade.ts','http.ts','plan.ts','read.ts'].map(f=>'scripts/retail/'+f),
    ...['case','grade','flow','independent','record'].map(f=>'test/retail-'+f+'.test.ts'),'e2e/retail-http.test.ts'];
  const archiveFile='scripts/retail/before-handoff.json';
  const bytes=await readFile(archiveFile);
  assert.equal(hash('sha256',bytes),'5f8d972d0ded5b3c6ba29e777fa38075f542e3d503f7245e06f786fa32ecdc3b');
  const early:Record<string,string[]>=legacy?JSON.parse(bytes.toString()):{};
  if(!legacy)sources.push(archiveFile,'specs/007-sales-review/audit-handoff.md',
    'scripts/retail/handoff.ts','test/retail-handoff.test.ts');
  const files=await Promise.all(sources.map(async name=>[name,hash('sha256',early[name]?.join('\n')??await readFile(name))]));
  return seal({engine:(await sourceSnapshot()).sourceSha256,files,archive});
}
export async function uciCoverage(){
  const {daily,manifest}=await loadAggregates();
  const r={all:daily.size,unobserved:0,drops:0,usable:0,gaps:0};
  for(const [sku,rows] of daily){
    const data=dataset(sku,rows,manifest);
    const {summary,triggered}=evaluateSales(data.diagnosisCase,data.observations);
    const missing=data.observations.filter(x=>x.status!=='ok').length;
    r.unobserved+=missing;
    if(!triggered)continue;
    r.drops++;
    if(missing){
      assert.throws(()=>reference({...data,salesSummary:summary}),/缺失|缺少/);
      r.gaps++;
    }else{reference({...data,salesSummary:summary});r.usable++}
  }
  return r;
}
export function parameters(phase:Phase,cells:Bucket[],parent:Lock|null){
  if(phase==='development'){
    assert.equal(parent,null);
    const grid=gradeGrid(cells.flatMap(c=>c.main));
    return {parent:null,parameter:choose(grid),grid};
  }
  assert.ok(phase==='confirmation'&&parent&&hex.test(parent.digest));
  return {parent:parent.digest,parameter:parent.parameter,grid:null};
}
export function prepare(phase:Phase,cells:Bucket[],choice:ReturnType<typeof parameters>){
  const blocks=cells.map(c=>finalize(c,choice.parameter));
  const totals=conclude(phase,blocks,choice.grid);
  const samples=cells.flatMap(c=>groups.flatMap(k=>c.samples[k]));
  return {core:{phase,blocks,totals,...choice},samples};
}
type Core=ReturnType<typeof prepare>['core'];
type Http=Awaited<ReturnType<typeof exercise>>;
export function sealReview(stamp:string,core:Core,http:Http){
  return {label,stamp,archive,...core,http};
}
export type Review=ReturnType<typeof sealReview>;
export function validate(v:Review,id:string,parent:Lock|null){
  assert.deepEqual(Object.keys(v).sort(),['label','stamp','archive','phase','blocks','totals','parent','parameter','grid','http'].sort());
  assert.equal(v.label,label);assert.match(id,hex);assert.equal(v.stamp,id);assert.equal(v.archive,archive);
  assert.equal(v.phase,parent?'confirmation':'development');
  const result=conclude(v.phase,v.blocks,v.grid);
  assert.deepEqual(v.totals,result);
  assert.equal(v.parent,parent?.digest??null);
  assert.deepEqual(v.parameter,parent?.parameter??choose(v.grid!));
  const h=v.http;
  const n=v.blocks.reduce((count,cell)=>count+groups.reduce((s,k)=>s+Math.min(5,cell[k].population.n),0),0);
  const exact=['tasks','confirmed','downloads','receipts','replays'] as const;
  assert.deepEqual(Object.keys(h).sort(),[...exact,'strong','reads',...states].sort());
  assert.ok(exact.every(k=>h[k]===n));assert.equal(h.strong,0);
  assert.ok(Number.isInteger(h.reads)&&h.reads>=n&&h.reads<=12*n);
  assert.ok(states.every(k=>Number.isInteger(h[k])&&h[k]>=0&&h[k]<=
    result.main.overall.statuses[k].n+result.sparse.overall.statuses[k].n));
  assert.equal(states.reduce((count,k)=>count+h[k],0),n);
}
const encode=(v:Review)=>JSON.stringify(v,null,2)+'\n';
export function readProof(text:string,digest:string,id:string,parent:Lock|null){
  assert.equal(seal(text),digest);
  const v:Review=JSON.parse(text);
  assert.equal(text,encode(v));
  validate(v,id,parent);return v;
}

export async function firstRun(){
  return readProof(await readFile('eval/results/retail-development.json','utf8'),
    'eddbc1e8ba9168da0812c5cafdb61b8a8f2a2fd9eee675f27855b8d8105a97a7',await stamp(true),null);
}
export async function matchEarlier(fresh:Review){
  const original=await firstRun();
  assert.equal(fresh.stamp,await stamp());
  assert.equal(encode({...fresh,stamp:original.stamp})===encode(original),true,'Development results changed');
}
export async function inspect(phase:Phase,digest:string,parent:Lock|null){
  const text=await readFile(path(phase),'utf8');
  const r=readProof(text,digest,await stamp(),parent);
  if(phase==='development')await matchEarlier(r);
  return {result:r,lock:{digest,parameter:r.parameter}};
}
export async function compute(phase:Phase,file:string,parent:Lock|null){
  const id=await stamp();
  const layout=phases(phase),cells=layout.map(slot=>stores.map(store=>buckets(slot,store)));
  let count=0;
  for await(const [store,sku,values] of series(file,phase)){
    const index=stores.indexOf(store);
    for(const [k,row] of cells.entries())include(row[index]!,sku,values.slice(k*56,(k+1)*56));
    count++;
    if(count%5000===0)console.log(phase,count,'store/item rows examined');
  }
  const all=cells.flat(),choice=parameters(phase,all,parent);
  const {core,samples}=prepare(phase,all,choice);
  console.log(phase,count,'store/item rows. HTTP checks',samples.length);
  const v=sealReview(id,core,await exercise(samples));
  validate(v,id,parent);
  const script=fileURLToPath(new URL('retail/audit.py',import.meta.url));
  await auditFile(script,file,encode(v));
  if(phase==='development')await matchEarlier(v);
  assert.equal(await stamp(),id);
  return v;
}
if(import.meta.main){
  const [cmd,file,previous,...extra]=process.argv.slice(2);
  assert.ok(cmd&&['--identity','--development','--confirmation','--confirm-dev','--confirm-final'].includes(cmd));
  assert.equal(extra.length,0);
  if(cmd==='--identity'){
    assert.equal(file,undefined);console.log(await stamp(),await uciCoverage());
  }else{
    const phase=cmd==='--development'||cmd==='--confirm-dev'?'development':'confirmation';
    assert.ok(file);
    if(phase==='development')assert.equal(previous,undefined);else assert.match(previous!,hex);
    const prior=phase==='development'?null:(await inspect('development',previous!,null)).lock;
    const result=await compute(phase,file,prior);
    const text=encode(result),key=seal(text);
    if(cmd==='--development'||cmd==='--confirmation')await writeFile(path(phase),text,{flag:'wx'});
    const checked=await inspect(phase,key,prior);
    console.log(JSON.stringify({phase,lock:checked.lock,visits:result.totals.checked,decision:result.totals.decision,http:result.http}));
  }
}
