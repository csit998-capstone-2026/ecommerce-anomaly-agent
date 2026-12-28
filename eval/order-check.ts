import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {createJsonReadOnlyTools, type BusinessDataset} from '../src/data/json-tools.ts';
import type {Metric} from '../src/domain/contracts.ts';
import {buildLedgers,score} from './independent-review.ts';
import {sourceSnapshot} from './source-snapshot.ts';

export async function compareOrderChecks(){
  const source=await sourceSnapshot();
  const ledgers=buildLedgers();
  const archive=JSON.parse(await readFile(new URL('results/independent-review-first.json',import.meta.url),'utf8'));
  const inputsSha256=hash('sha256',JSON.stringify(ledgers.map(l=>[l.scope,l.rows])));
  assert.equal(inputsSha256,archive.provenance.inputsSha256);
  const cases=[];
  async function predict(data:BusinessDataset, accounting:boolean) {
    const queries:Metric[]=[];
    const tools=createJsonReadOnlyTools(data);
    const result=await diagnoseWithTools(data.diagnosisCase,{...tools,queryMetric(metric,signal){
      queries.push(metric);
      return tools.queryMetric(metric,signal);
    }},{diagnosticControls:{availability:true,weekday:true,phase:true,accounting},maxFollowUpQueries:4,maxRepairRounds:1});
    const v=result.verification;
    return {status:v.status,top:result.ranking[0]?.cause??null,initial:v.initialCause??null,later:v.laterCause??null,
      orderCheck:v.orderCheck,queries};
  }
  for (const {scope,rows,family,template} of ledgers){
    const data={diagnosisCase:scope,observations:rows,synthetic:true};
    const off=await predict(data,false),on=await predict(data,true);
    cases.push({caseId:scope.caseId,family,template,off:{...off,...score(family,off)},on:{...on,...score(family,on)}});
  }
  const totals=(items:typeof cases,mode:'on'|'off')=>{
    const values=items.map(r=>r[mode]);
    return {cases:values.length,correct:values.filter(r=>r.correct).length,wrongStrong:values.filter(r=>r.wrongStrong).length,
      falseAbstentions:values.filter(r=>r.falseAbstention).length,queries:values.reduce((sum,r)=>sum+r.queries.length,0)};
  };
  const byFamily=[...new Set(cases.map(r=>r.family))].map(family=>{
    const rows=cases.filter(r=>r.family===family);
    return {family,off:totals(rows,'off'),on:totals(rows,'on')};
  });
  const mock=async(name:string)=>JSON.parse(await readFile(new URL('../data/mock-v1/files/evaluation/commerce.'+name+'.json',import.meta.url),'utf8'));
  const inputs:BusinessDataset[]=await mock('inputs');
  const labels=await mock('labels');
  const regressions=[];
  for(const data of inputs){
    const key=labels.find((row:{caseId:string})=>row.caseId===data.diagnosisCase.caseId);
    const old=await predict(data,false);
    const next=await predict(data,true);
    const unsafe=(p:typeof next)=>p.status==='supported' && (!key.decisionSupported || !key.causes.includes(p.top));
    if(!unsafe(old)&&unsafe(next))regressions.push(data.diagnosisCase.caseId);
  }
  const off=totals(cases,'off'),on=totals(cases,'on');
  const newClaims=cases.filter(r=>!r.off.issued&&r.on.issued).map(r=>({id:r.caseId,family:r.family,correct:r.on.correct}));
  const passed=on.wrongStrong<=off.wrongStrong && on.falseAbstentions<=off.falseAbstentions &&
    on.correct>off.correct && regressions.length===0 && newClaims.every(r=>r.correct);
  assert.equal((await sourceSnapshot()).sourceSha256,source.sourceSha256,'Sources changed during evaluation');
  return {synthetic:true,developmentOnly:true,inputsSha256,source,off,on,passed,regressions,newClaims,byFamily,cases};
}
if (import.meta.main) {
  const result=await compareOrderChecks();
  await writeFile(new URL('results/order-check.json',import.meta.url),JSON.stringify(result,null,2)+'\n');
  console.log({off:result.off,on:result.on,passed:result.passed,regressions:result.regressions,
    addedByFamily:result.newClaims.map(r=>r.family)});
  if(!result.passed)process.exitCode=1;
}
