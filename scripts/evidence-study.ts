import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { confirmationData } from './confirmation.ts';
import { createJsonReadOnlyTools, validateBusinessDataset } from '../src/data/json-tools.ts';
import { diagnoseWithTools, type DiagnosisReport } from '../src/agent/diagnose.ts';
import { selectReportContext, reportChunks } from '../src/algorithms/report-budget.ts';
import { selectContext,type SelectedContextChunk } from '../src/algorithms/context-budget.ts';
import { selectBalancedContext } from '../src/algorithms/context-selection-variant.ts';
import { localTokenizer } from '../src/experiments/replay.ts';

export const budgets = [16,32,64,128,512] as const;
const methods=['priority','balanced','report'] as const;
type Counter=(s:string)=>number;

export function measureSelection(report:DiagnosisReport, items:readonly SelectedContextChunk[], budget:number,count:Counter) {
  const chunks=new Map(reportChunks(report.evidence).map(e=>[e.id,e]));
  const ids=new Set<string>();
  let tokens=0;
  for(const item of items){
    const source=chunks.get(item.id);
    assert.ok(source&&!ids.has(item.id),'Invalid citation');
    assert.equal(item.text,item.mode==='full'?source.fullText:source.summaryText);
    ids.add(item.id);
    tokens+=count(item.text);
  }
  const chosen=report.evidence.filter(e=>ids.has(e.evidenceId));
  const lead=chosen.some(e=>e.cause===report.ranking[0]?.cause&&e.polarity==='supports');
  const counter=chosen.some(e=>e.polarity==='contradicts');
  const later=chosen.some(e=>e.cause===report.verification.laterCause&&e.polarity==='supports');
  return {lead,counter,both:lead&&counter,later,items:items.length,full:items.filter(i=>i.mode==='full').length,
    tokens,overflow:tokens>budget};
}

export function compareEvidence(report:DiagnosisReport,id:string,count:Counter){
  const {evidence}=report, chunks=reportChunks(evidence);
  const focus={lead:report.ranking[0]?.cause,later:report.verification.laterCause};
  const eligibleLead=evidence.some(e=>e.cause===focus.lead&&e.polarity==='supports');
  const eligibleCounter=evidence.some(e=>e.polarity==='contradicts');
  const eligibleLater=evidence.some(e=>e.cause===focus.later&&e.polarity==='supports');
  return budgets.map(budget=>{
    const score=(selection:ReturnType<typeof selectContext>)=>{
      const value=measureSelection(report,selection.items,budget,count);
      assert.equal(selection.estimatedTokens,value.tokens);
      return value;
    };
    return {id,budget,empty:!evidence.length,eligibleLead,eligibleCounter,eligibleLater,
      priority:score(selectContext(chunks,budget,count)),
      balanced:score(selectBalancedContext(chunks,budget,count)),
      report:score(selectReportContext(evidence,focus,budget,count))};
  });
}
type Row=ReturnType<typeof compareEvidence>[number];

export function evidenceSummary(rows:Row[]){
  const cases=new Set(rows.map(x=>x.id)).size;
  assert.ok(cases>0);
  assert.equal(rows.length,cases*budgets.length);
  assert.equal(new Set(rows.map(x=>JSON.stringify([x.id,x.budget]))).size,rows.length);
  const summarize=(part:Row[])=>{
    const n=(fn:(r:Row)=>boolean)=>part.filter(fn).length;
    const scores=(method:typeof methods[number])=>{
      const sum=(fn:(r:Row)=>number)=>part.reduce((v,r)=>v+fn(r),0);
      return {lead:n(r=>r[method].lead),counter:n(r=>r[method].counter),both:n(r=>r[method].both),
        later:n(r=>r[method].later),items:sum(r=>r[method].items),full:sum(r=>r[method].full),
        tokens:sum(r=>r[method].tokens),overflow:n(r=>r[method].overflow),
        leadLost:n(r=>!r[method].lead&&(r.priority.lead||r.balanced.lead)),
        vsPriority:{wins:n(r=>r[method].both&&!r.priority.both),losses:n(r=>!r[method].both&&r.priority.both)},
        vsBalanced:{wins:n(r=>r[method].both&&!r.balanced.both),losses:n(r=>!r[method].both&&r.balanced.both)}};
    };
    return {n:part.length,empty:n(r=>r.empty),eligibleLead:n(r=>r.eligibleLead),
      eligibleCounter:n(r=>r.eligibleCounter),eligibleBoth:n(r=>r.eligibleCounter&&r.eligibleLead),
      eligibleLater:n(r=>r.eligibleLater),priority:scores('priority'),balanced:scores('balanced'),report:scores('report')};
  };
  const byBudget=budgets.map(budget=>{
    const part=rows.filter(x=>x.budget===budget);
    assert.equal(part.length,cases);
    return {budget,...summarize(part)};
  });
  const pooled=summarize(rows);
  return {cases,byBudget,pooled,promote:!pooled.report.overflow&&!pooled.report.leadLost};
}

export async function evidenceStudy(){
  const inputs=confirmationData().inputs;
  for(let i=1;i<=6;i++){
    const path=new URL('../data/mock-v1/files/examples/sample-0'+i+'.json',import.meta.url);
    inputs.push(validateBusinessDataset(JSON.parse(await readFile(path,'utf8'))));
  }
  const rawCount=await localTokenizer(),cache=new Map<string,number>();
  const count=(s:string)=>{
    if(!cache.has(s))cache.set(s,rawCount(s));
    return cache.get(s)!;
  };
  const rows:Row[]=[];
  for(const data of inputs){
    const report=await diagnoseWithTools(data.diagnosisCase,createJsonReadOnlyTools(data));
    rows.push(...compareEvidence(report, data.diagnosisCase.caseId,count));
  }
  const summary=evidenceSummary(rows);
  return {scope:'288 internal regression inputs and 6 demos. Five correlated budgets. Per-fragment cl100k_base only.',
    inputsHash:createHash('sha256').update(JSON.stringify(inputs)).digest('hex'),
    rowsHash:createHash('sha256').update(JSON.stringify(rows)).digest('hex'),summary};
}

if(import.meta.main){
  const target=new URL('../eval/results/evidence-study.json',import.meta.url);
  const result=await evidenceStudy();
  if(process.argv[2]==='--check')assert.deepEqual(result,JSON.parse(await readFile(target,'utf8')));
  else if(process.argv[2]!=='--preview'){
    assert.equal(process.argv[2],undefined);
    await writeFile(target,JSON.stringify(result,null,2)+'\n');
  }
  console.table(result.summary.byBudget.map(row=>({budget:row.budget,n:row.eligibleBoth,
    old:row.priority.both,balanced:row.balanced.both,report:row.report.both,
    leadLost:row.report.leadLost,overflow:row.report.overflow})));
  console.log(JSON.stringify(result.summary.pooled));
}
