import assert from 'node:assert/strict';
import {createHash,hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {sameSnapshot} from '../src/runtime/publication.ts';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {casesFor,scenarios,config,type Example} from './market/generate.ts';
import {prepareNote,methods,questions,budgets} from './inquiry/compare.ts';
import {reviewScore,pool,interval,conclusion,type Score} from './inquiry/score.ts';

const root=new URL('../',import.meta.url);
const output=new URL('eval/results/question-study.json',root);
const digest=(v:unknown)=>hash('sha256',JSON.stringify(v));
const load=async(name:string)=>JSON.parse(await readFile(new URL(name,root),'utf8'));
type Counter=(s:string)=>number;
export async function assessInput(input:Example['input'],tokenize:Counter){
  const version=versionOf(input);
  const source=acceptBusinessInput(input);
  const cache=new Map<string,number>();
  const count=(value:string)=>{
    if(!cache.has(value))cache.set(value,tokenize(value));
    return cache.get(value)!;
  };
  const report=await diagnoseWithTools(source.diagnosisCase,createSnapshotReadTools(source,version),
    {synthetic:source.synthetic,provenance:source.provenance,contextTokenCounter:count});
  assert.ok(sameSnapshot(source,report,count));
  assert.equal(report.contextBudgetTokens,1024);
  const original=digest(report),query=prepareNote(report,count);
  const hashGrid=createHash('sha256'),rows:Score[]=[];
  for(const budget of budgets){
    for(let i=0;i<questions.length;i++){
      const actual=query(i,budget);
      assert.equal(actual.limit,budget);assert.equal(actual.index,i);
      const score=reviewScore(report,actual,count);
      rows.push(score);hashGrid.update(JSON.stringify([actual,score])+'\n');
    }
  }
  assert.equal(digest(report),original);assert.equal(versionOf(input),version);
  return {id:source.diagnosisCase.caseId,version,context:digest(report.context),
    queries:report.queriedMetrics.length,grid:hashGrid.digest('hex'),rows};
}
type Result=Awaited<ReturnType<typeof assessInput>>;
const width=questions.length,batch=scenarios.length;
const main=budgets.indexOf(32);

export function panel(records:Result[]){
  assert.equal(new Set(records.map(r=>r.id)).size,records.length);
  assert.ok(records.every(r=>r.rows.length===width*budgets.length));
  const take=(slot:number,q?:number)=>pool(records.flatMap(({rows})=>
    q===undefined?rows.slice(width*slot,width*(slot+1)):[rows[width*slot+q]!]));
  const byQuestion=questions.map((_,i)=>take(main,i));
  const byLimit=budgets.map((_,i)=>take(i));
  return {primary:byQuestion[0]!,mainSix:byLimit[main]!,byQuestion,budgets:byLimit};
}
export function byProduct(records:Result[],n:number){
  assert.equal(records.length,n*batch);
  return Array.from({length:n},(_,p)=>{
    const part=records.slice(p*batch,p*batch+batch);
    const {primary,mainSix}=panel(part);
    const compact=(v:typeof primary)=>methods.map(k=>[v.cells[k].both,v.cells[k].balanced,v.cells[k].counterLost]);
    return {prior:compact(primary),all:compact(mainSix),fingerprint:digest(part.map(({rows,...info})=>info))};
  });
}
function uncertainty(products:ReturnType<typeof byProduct>,key:'prior'|'all'){
  return Object.fromEntries(methods.filter(k=>k!=='kept').map(k=>[k,interval(products.map(p=>
    p[key][methods.indexOf('kept')]![0]!-p[key][methods.indexOf(k)]![0]!),key==='prior'?batch:batch*width)]));
}

async function receipt(){
  const paths=['specs/002-operator-reliability/question-handoff.md','package-lock.json','scripts/market/generate.ts',
    'scripts/question-study.ts','scripts/inquiry/choose.ts','scripts/inquiry/compare.ts','scripts/inquiry/score.ts',
    'test/inquiry-choice.test.ts','test/inquiry-questions.test.ts','test/question-score.test.ts',
    'test/question-study.test.ts','eval/results/market-manifest.json','eval/results/chain-study.json'];
  const files=Object.fromEntries(await Promise.all(paths.map(async p=>[p,hash('sha256',await readFile(new URL(p,root)))])));
  return {files,runtime:(await sourceSnapshot()).sourceSha256};
}
async function measure(){
  const source=await receipt(),count=await localTokenizer();
  const reports:Result[]=[],inputs=createHash('sha256');
  const contract=await load('eval/results/market-manifest.json');
  const prior=await load('eval/results/chain-study.json');
  for(let i=0;i<config.confirmation.products;i++){
    for(const {input,costs} of casesFor('confirmation',i)){
      inputs.update(JSON.stringify({input,costs})+'\n');
      const r=await assessInput(input,count);
      if(i<3){
        for(const {budget,rows} of prior.trials){
          const recorded=rows.find((x:any)=>x.mode==='clean'&&x.id===r.id).local;
          if(budget===1024)assert.equal(r.context,recorded.context);
          if(budget===32)assert.equal(r.rows[main*width]!.cells.general.both,Number(recorded.joint));
          assert.equal(recorded.reads,r.queries);
        }
      }
      reports.push(r);
    }
    if((i+1)%12===0)console.log('Products checked',i+1);
  }
  assert.equal(inputs.digest('hex'),contract.confirmation.inputs);
  assert.equal(new Set(reports.map(r=>r.id)).size,1248);
  const known=reports.slice(0,3*batch),rest=reports.slice(3*batch);
  const products=byProduct(rest,93),replay=panel(known),paired=panel(rest);
  const decision=conclusion(paired.primary,paired.mainSix);
  const ranges={primary:uncertainty(products,'prior'),mainSix:uncertainty(products,'all')};
  assert.deepEqual(source,await receipt());
  return {format:'question-review-v1',source,inputs:contract.confirmation.inputs,questions,budgets,methods,
    decision,replay,paired,ranges,products,rows:digest(reports)};
}
if(import.meta.main){
  const mode=process.argv[2];
  if(process.argv.length!==3||!['--record','--check'].includes(mode!))throw Error('Use --record or --check');
  const result=await measure();
  const data=JSON.stringify(result)+'\n';
  if(mode==='--record')await writeFile(output,data,{flag:'wx'});
  else assert.ok(data===await readFile(output,'utf8'),'Question study changed');
  console.log(mode,result.decision,result.paired.primary.n,methods.map(k=>[k,result.paired.primary.cells[k].both]));
}
