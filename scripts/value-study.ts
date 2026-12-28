import assert from 'node:assert/strict';
import {createHash,hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {getEncoding} from 'js-tiktoken';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import type {BusinessDataset} from '../src/data/json-tools.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {sameSnapshot} from '../src/runtime/publication.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {casesFor,scenarios} from './market/generate.ts';
import {questions} from './inquiry/compare.ts';
import {privateFile} from './local-report-file.ts';
import {valueSource,layouts} from './value-prompt/format.ts';
import {prepare,methods,type Counter} from './value-prompt/select.ts';
import {limits,reserve,score,entries,aggregate,paired,gate,type Card} from './value-prompt/grade.ts';

const rowsFile='eval/results/value-cases.ndjson',studyFile='eval/results/value-study.json';
const sha=(s:string|Buffer)=>hash('sha256',s);
const digest=(value:unknown)=>sha(JSON.stringify(value));
const windowIndex=limits.indexOf(1024);
const file=async(path:string)=>readFile(path,'utf8');
const batch=scenarios.length;

export function cases(){
  return Array.from({length:120},(_,p)=>scenarios.map((_,i)=>({product:p<96?p:p-96+3,i,alternate:p>=96}))).flat();
}
export function fragment(raw:BusinessDataset){
  const input=structuredClone(raw);
  for(const row of input.observations)row.source+='-'+(Math.floor(Date.parse(row.observedDate)/86400000)%2?'a':'b');
  return input;
}

export async function experiment(raw:BusinessDataset,cl:Counter,alt?:Counter){
  const version=versionOf(raw);
  const data=acceptBusinessInput(raw);
  const r=await diagnoseWithTools(data.diagnosisCase,createSnapshotReadTools(data,version),
    {synthetic:data.synthetic,provenance:data.provenance,contextTokenCounter:cl});
  assert.ok(sameSnapshot(data,r,cl));
  assert.equal(r.contextBudgetTokens,1024);
  const original=digest(r);
  const read=valueSource(r);
  const run=(count:Counter)=>questions.map((_,i)=>{
    const q=read(i),evaluate=prepare(q,count);
    return score(q,limits.map(n=>evaluate(n,reserve)),count);
  });
  const decision=digest([r.verification,r.ranking,r.evidence,r.queriedMetrics,r.salesSummary,r.context]);
  const record={version,decision,reads:r.queriedMetrics.length,cl:run(cl),...alt&&{alt:run(alt)}};
  assert.equal(digest(r),original);assert.equal(versionOf(raw),version);
  return record;
}
type Sample=Awaited<ReturnType<typeof experiment>>;
export function checkCase(result:Sample,raw:BusinessDataset,all:boolean){
  assert.equal(result.version,versionOf(raw));
  assert.match(result.decision,/^[0-9a-f]{64}$/);
  assert.ok(Number.isSafeInteger(result.reads)&&result.reads>=2&&result.reads<=12);
  assert.equal(result.alt!==undefined,all);
  for(const set of [result.cl,...all?[result.alt!]:[]]){
    assert.equal(set.length,questions.length);
    for(const card of set)entries(card,0);
  }
  if(result.alt)assert.deepEqual(result.alt.map(v=>v.available),result.cl.map(v=>v.available));
}

function panel(data:Sample[],which:'cl'|'alt'){
  assert.equal(data.length%batch,0);
  const products=Array.from({length:data.length/batch},(_,i)=>data.slice(i*batch,(i+1)*batch).map(r=>r[which]!));
  const cards=(i?:number)=>products.map(group=>group.flatMap(values=>i===undefined?values:[values[i]!]));
  const describe=(rows:Card[][],n:number)=>({counts:aggregate(rows.flat(),n),paired:paired(rows,n)});
  const first=cards(0),all=cards();
  return {products:products.length,primary:describe(first,windowIndex),
    byLimit:limits.map((_,i)=>describe(all,i)),byTopic:questions.map((_,i)=>describe(cards(i),windowIndex))};
}

export function summary(rows:Sample[]){
  assert.equal(rows.length,120*batch);
  const dev=rows.slice(0,3*batch),main=rows.slice(3*batch,96*batch),split=rows.slice(96*batch);
  const changes=split.filter((r,i)=>r.decision!==main[i]!.decision).length;
  const cl=panel(main,'cl');
  return {development:panel(dev,'cl'),developmentAlt:panel(dev,'alt'),regular:cl,alternateVocabulary:panel(main,'alt'),
    alternatingSources:{changedDecisions:changes,...panel(split,'cl')},
    adoption:gate(cl.primary.counts,cl.byLimit[windowIndex]!.counts)};
}

async function identity(){
  const paths=['package-lock.json','specs/002-operator-reliability/value-prompt.md',
    'scripts/market/generate.ts','eval/results/market-manifest.json','scripts/inquiry/compare.ts',
    'scripts/inquiry/score.ts','scripts/context-packet.ts','scripts/value-study.ts',
    ...['format','read','select','grade'].map(name=>'scripts/value-prompt/'+name+'.ts'),
    ...['format','selection','grade','study'].map(name=>'test/value-'+name+'.test.ts')];
  const files=Object.fromEntries(await Promise.all(paths.map(async p=>[p,sha(await readFile(p))])));
  return {files,runtime:(await sourceSnapshot()).sourceSha256};
}

async function run(mode:string){
  assert.ok(['--trial','--check','--record','--reproduce'].includes(mode));
  const check=mode==='--check',trial=mode==='--trial';
  const count=(name:'cl100k_base'|'o200k_base')=>{
    const encoder=getEncoding(name);
    return (text:string)=>encoder.encode(text,[],[]).length;
  };
  const cl=check?null:count('cl100k_base'),alt=check?null:count('o200k_base');
  const source=await identity();
  const frozen=JSON.parse(await file('eval/results/market-manifest.json')).confirmation;
  const original=check||mode==='--reproduce'?await file(rowsFile):null;
  const prior:Sample[]=original?original.trimEnd().split('\n').map(line=>JSON.parse(line)):[];
  if(original)assert.equal(prior.length,120*batch);
  const inputs=createHash('sha256');
  const records:Sample[]=[];
  const registry=cases();
  for(let offset=0;offset<registry.length;offset+=batch){
    const {product,alternate}=registry[offset]!;
    if(trial&&!(product<3||alternate&&product===3))continue;
    for(const {input,costs} of casesFor('confirmation',product)){
      if(!alternate)inputs.update(JSON.stringify({input,costs})+'\n');
      const data=alternate?fragment(input):input;
      const result=check?prior[records.length]!:await experiment(data,cl!,alternate?undefined:alt!);
      checkCase(result,data,!alternate);records.push(result);
    }
    if(!check||records.length%(24*batch)===0)console.log(alternate?'alternate':'regular',product+1,'checked',records.length);
  }
  if(trial){
    assert.equal(records.length,52);
    const dev=panel(records.slice(0,39),'cl');
    console.table(dev.primary.counts.methods);
    console.log('Trial only, no data written.');return;
  }
  const lines=records.map(v=>JSON.stringify(v)+'\n').join('');
  assert.equal(inputs.digest('hex'),frozen.inputs);
  assert.deepEqual(source,await identity());
  const result={format:'value-prompt-v1',source,inputs:frozen.inputs,data:sha(lines),limits,reserve,
    topics:questions.map(v=>v.topics),methods,layouts,summary:summary(records)};
  const out=JSON.stringify(result)+'\n';
  if(mode==='--record'){
    await privateFile(rowsFile,lines);
    await privateFile(studyFile,out);
  }else{
    assert.equal(sha(lines),sha(original!));assert.equal(sha(out),sha(await file(studyFile)));
  }
  console.log(mode,'Matched',records.length,'inputs;',result.data,sha(out));
  console.log('Adoption',result.summary.adoption,'Changed decisions',result.summary.alternatingSources.changedDecisions);
  console.table(result.summary.regular.primary.counts.methods);
}
if(import.meta.main)await run(process.argv[2]!);
