import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFile,writeFile } from 'node:fs/promises';
import { operatorCode } from '../eval/operator-provenance.ts';
import { checkEquivalence } from '../eval/operator-equivalence.ts';
import { diagnoseWithTools,type DiagnosisReport } from '../src/agent/diagnose.ts';
import { createSnapshotReadTools } from '../src/data/snapshot-tools.ts';
import { versionOf } from '../src/runtime/requests.ts';
import { confirmationData,decisionFor,fingerprints } from './confirmation.ts';
import { encodeReadLog } from './operator-study.ts';

const directory=new URL('../eval/results/',import.meta.url);
const target=new URL('operator-reference.json',directory);
const regressionHash='a4046f817c038f5cefa4ebd75cd83d31dd13d1dc03e426e375c96f4973376ce8';
const historyHash='c49a16fbd9d780d7a7f4ae4c0b60742974b9da5687376ec72bc9cbbf0c26482f';
const expectedHash='9a5685ecee88fbe7523c8e573972ec1c921f077648a5215d08979a96c25a78c2';
const schema='operator-confirmation-v1';
type Benchmark={source:Awaited<ReturnType<typeof operatorCode>>;rows:{
  id:string;profile:number;scenario:string;primary:string;later:string|null;
  values:{adaptive4:{d:string;r:string;l:boolean}};
}[]};

export function predictionOf(report:DiagnosisReport){
  const v=report.verification;
  return {decision:decisionFor(v.status,report.ranking[0]!.cause),status:v.status,reason:v.reason,
    reads:report.queriedMetrics,initial:v.initialCause??null,later:v.laterCause??null};
}
type Prediction=ReturnType<typeof predictionOf>;
type Pack={schema:string;previous:string;baseline:string;predictions:Prediction[];
  rows:Array<{id:string;result:number;digest:string}>};
export function predictionDigest(p:Prediction){
  return hash('sha256',JSON.stringify([p.decision,p.status,p.reason,p.reads,p.initial,p.later]));
}

async function fixtures(){
  const [archive,regression,source]=await Promise.all([
    readFile(new URL('confirmation-first.json',directory)),
    readFile(new URL('operator-regression.json',directory)),operatorCode(),
  ]);
  assert.equal(hash('sha256',archive),historyHash,'First submission changed');
  assert.equal(hash('sha256',regression),regressionHash,'Frozen regression set changed');
  const set=confirmationData();
  const initial=JSON.parse(archive.toString());
  assert.deepEqual(fingerprints(set),initial.fingerprints);
  const recorded:Benchmark=JSON.parse(regression.toString());
  await checkEquivalence(source);
  return {set,recorded};
}

export function validateReference(data:Pack,regression:Benchmark){
  assert.equal(data.schema,schema);
  assert.equal(data.previous,historyHash);
  assert.equal(data.baseline,regressionHash);
  assert.equal(data.rows.length,288);
  assert.equal(regression.rows.length,data.rows.length);
  const seen=new Set<string>();
  const ids=new Set<string>();
  const rows=data.rows.map(({id,result,digest},i)=>{
    assert.ok(Number.isSafeInteger(result)&&result>=0&&result<data.predictions.length);
    const prediction=data.predictions[result]!;
    const stored=regression.rows[i]!;
    assert.equal(id,stored.id);
    assert.equal(ids.has(id),false);
    ids.add(id);
    assert.equal(predictionDigest(prediction),digest,id);
    seen.add(digest);
    assert.deepEqual({d:prediction.decision,l:prediction.later==='stockout',r:encodeReadLog(prediction.reads)},
      stored.values.adaptive4,id);
    return {label:{caseId:id,primary:stored.primary,profile:stored.profile,scenario:stored.scenario},
      default:prediction,digest};
  });
  assert.equal(seen.size,data.predictions.length);
  return rows;
}

export async function loadReference(){
  const [{set,recorded},bytes]=await Promise.all([fixtures(),readFile(target)]);
  assert.equal(hash('sha256',bytes),expectedHash,'The approved operator prediction file has changed');
  const rows=validateReference(JSON.parse(bytes.toString()),recorded);
  for(const [i,r] of rows.entries()){
    const label=set.labels[i]!;
    assert.deepEqual(r.label,{caseId:label.caseId,primary:label.primary,profile:label.profile,scenario:label.scenario});
    assert.equal(recorded.rows[i]!.later,label.secondary);
  }
  return {rows,regression:recorded};
}

async function record(){
  const {set,recorded}=await fixtures();
  const data:Pack={schema,previous:historyHash,baseline:regressionHash,predictions:[],rows:[]};
  const unique=new Map<string,number>();
  // No profile, labels or experimental settings enter the operational path.
  for(const input of set.inputs){
    const tools=createSnapshotReadTools(input,versionOf(input));
    const prediction=predictionOf(await diagnoseWithTools(input.diagnosisCase,tools,
      {synthetic:input.synthetic,provenance:input.provenance}));
    const digest=predictionDigest(prediction);
    if(!unique.has(digest)){
      unique.set(digest,data.predictions.length);
      data.predictions.push(prediction);
    }
    data.rows.push({id:input.diagnosisCase.caseId,result:unique.get(digest)!,digest});
  }
  validateReference(data,recorded);
  return Buffer.from(JSON.stringify(data,null,2)+'\n');
}
if(import.meta.main){
  const action=process.argv[2];
  if(action==='--record'){
    const bytes=await record();
    await writeFile(target,bytes,{flag:'wx'});
    console.log('Registered reference, SHA-256',hash('sha256',bytes));
  }else if(action==='--check'||action==='--reproduce'){
    const {rows}=await loadReference();
    if(action==='--reproduce')assert.deepEqual(await record(),await readFile(target));
    console.log('Verified',rows.length,'exact predictions for known cases');
  }else throw Error('Expected --check, --record or --reproduce');
}
