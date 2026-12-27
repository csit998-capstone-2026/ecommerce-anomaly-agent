import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {getEncoding} from 'js-tiktoken';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {casesFor,scenarios} from './market/generate.ts';
import {questions} from './inquiry/compare.ts';
import {privateFile} from './local-report-file.ts';
import {reserve} from './value-prompt/grade.ts';
import {inputs,rotate,sourceVersions,compare,validate,limits,panel,type RecordRow} from './source-sequence/study.ts';
import {formats,policies} from './source-sequence/choose.ts';

const rowsFile='eval/results/source-cases.ndjson',resultFile='eval/results/source-study.json';
const sha=(x:string|Buffer)=>hash('sha256',x);
const file=(name:string)=>readFile(name,'utf8');
const batch=scenarios.length;
type Primary={methods:Record<typeof policies[number],{complete:number}>;compared:Record<'old'|'daily',{loss:number}>};
export function adoption({methods,compared}:Primary){
  assert.equal(compared.old.loss+compared.daily.loss,0);
  return {gainOverOriginal:methods.cycle.complete>methods.old.complete,additionalGain:methods.cycle.complete>methods.daily.complete};
}
function group(products:RecordRow[][]){
  const lists=(q?:number)=>products.map(g=>g.flatMap(row=>q===undefined?row.cards:[row.cards[q]!]));
  const all=lists();
  const primary=panel(lists(0),1);
  return {primary,byLimit:limits.map((_,i)=>panel(all,i)),
    byTopic:questions.slice(1).map((_,j)=>panel(lists(j+1),1))};
}
function summary(products:RecordRow[][]){
  assert.equal(products.length,inputs().length);
  const result=Object.fromEntries(sourceVersions.map((style,k)=>[style,group(products.slice(24+k*69,24+(k+1)*69))]));
  return {recovery:group(products.slice(0,24)),result,gate:adoption(result.alternate.primary)};
}
async function identity(){
  const paths=['package-lock.json','specs/002-operator-reliability/source-sequence.md',
    'scripts/market/generate.ts','scripts/inquiry/compare.ts','scripts/inquiry/score.ts','scripts/context-packet.ts',
    'scripts/value-study.ts','eval/results/value-study.json','eval/results/value-cases.ndjson','scripts/source-study.ts',
    ...['format','read','select','grade'].map(n=>'scripts/value-prompt/'+n+'.ts'),
    ...['choose','codec','study'].map(n=>'scripts/source-sequence/'+n+'.ts'),
    ...['selection','sequence','study'].map(n=>'test/source-'+n+'.test.ts')];
  const files=Object.fromEntries(await Promise.all(paths.map(async f=>[f,sha(await readFile(f))])));
  return {files,runtime:(await sourceSnapshot()).sourceSha256};
}
async function run(mode:string){
  assert.ok(['--check','--trial','--record','--reproduce'].includes(mode));
  const trial=mode==='--trial',check=mode==='--check';
  const stamp=await identity();
  const original=await file('eval/results/value-cases.ndjson');
  assert.equal(sha(original),'9857d15841ab1c12f34521fd527376906322c5051b84a952e0c21a86d40bf368');
  const anchor=original.trimEnd().split('\n').map(row=>JSON.parse(row));
  assert.equal(anchor.length,120*batch);
  const prior=check||mode==='--reproduce'?await file(rowsFile):null;
  const entries:RecordRow[]=prior?prior.trimEnd().split('\n').map(row=>JSON.parse(row)):[];
  if(prior)assert.equal(entries.length,inputs().length*batch);
  const enc=check?null:getEncoding('cl100k_base');
  const count=(text:string)=>enc!.encode(text,[],[]).length;
  const queue=trial?sourceVersions.flatMap(style=>[0,1,2].map(product=>({style,product,layer:'dry'}))):inputs();
  const products:RecordRow[][]=[];
  for(const {product,layer,style} of queue){
    const recovery=layer==='recovery';
    const records:RecordRow[]=[];
    const values=casesFor('confirmation',product);
    for(const [i,{input}] of values.entries()){
      const before=sha(JSON.stringify(input));
      const changed=rotate(input,product,style);
      const reference=anchor[(recovery?product+96-3:product)*batch+i]!;
      const restored={...changed,observations:changed.observations.map((row,j)=>({...row,source:input.observations[j]!.source}))};
      assert.equal(sha(JSON.stringify(restored)),before);assert.equal(sha(JSON.stringify(input)),before);
      const row=check?entries[products.length*batch+i]!:await compare(changed,count);
      validate(row,changed,reference,recovery||style==='original');
      records.push(row);
    }
    assert.equal(records.length,batch);products.push(records);
    if(!check||products.length%30===0)console.log(layer,style,product,'checked',products.length*batch);
  }
  if(trial){
    for(const [k,name] of sourceVersions.entries()){
      const v=group(products.slice(3*k,3*k+3));
      console.log(name,v.primary.available,policies.map(method=>v.primary.methods[method].complete));
    }
    console.log('Development only, no data written.');return;
  }
  assert.deepEqual(stamp,await identity());
  const lines=products.flat().map(row=>JSON.stringify(row)+'\n').join('');
  const report={format:'source-sequence-v1',source:stamp,data:sha(lines),reserve,limits,policies,formats,
    topics:questions.map(q=>q.topics),conditions:sourceVersions,summary:summary(products)};
  const out=JSON.stringify(report)+'\n';
  if(mode==='--record'){await privateFile(rowsFile,lines);await privateFile(resultFile,out)}
  else{assert.equal(sha(lines),sha(prior!));assert.equal(sha(out),sha(await file(resultFile)))}
  console.log(mode,products.length*batch,sha(lines),sha(out));
  console.log(report.summary.gate);
  for(const [key,g] of Object.entries({recovery:report.summary.recovery,...report.summary.result})){
    const {n,available,methods}=g.primary;
    console.log(key,n,available,policies.map(p=>methods[p].complete));
  }
}

if(import.meta.main)await run(process.argv[2]!);
