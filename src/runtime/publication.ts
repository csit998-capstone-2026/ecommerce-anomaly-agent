import { isDeepStrictEqual } from 'node:util';
import type { DiagnosisReport } from '../agent/diagnose.ts';
import { summarizeSales,verifyConclusion } from '../algorithms/verification.ts';
import { rankCauses } from '../algorithms/ranking.ts';
import { reportChunks } from '../algorithms/report-budget.ts';
import type { BusinessDataset } from '../data/json-tools.ts';
import { METRIC_UNITS } from '../domain/contracts.ts';

/** All data in this graph came from validated JSON or a newly cloned result. */
export function seal<T>(value:T):T {
  if(value!==null&&typeof value==='object'&&!Object.isFrozen(value)){
    Object.freeze(value);
    for(const child of Object.values(value))seal(child);
  }
  return value;
}

function consistentContext(report:DiagnosisReport){
  const remaining=new Map(reportChunks(report.evidence).map(chunk=>[chunk.id,chunk]));
  const {context,contextBudgetTokens:limit}=report;
  if(!Number.isSafeInteger(limit)||limit<0)return false;
  let tokens=0;
  for(const item of context.items){
    const fact=remaining.get(item.id);
    if(!fact||item.category!==fact.category||!['full','summary'].includes(item.mode)||
        item.text!==(item.mode==='full'?fact.fullText:fact.summaryText)||
        !Number.isSafeInteger(item.estimatedTokens)||item.estimatedTokens<1)return false;
    remaining.delete(item.id);
    tokens+=item.estimatedTokens;
  }
  return tokens<=limit&&tokens===context.estimatedTokens&&
    remaining.size===context.omittedIds.length&&context.omittedIds.every(id=>remaining.delete(id));
}

/** Rebuild business decisions over the exact delivered rows. This deliberately
 * does not contact an adapter or run the Agent a second time. */
export function sameSnapshot(dataset:BusinessDataset,report:DiagnosisReport): boolean {
  try{
    const input=dataset.diagnosisCase;
    if(!isDeepStrictEqual(input,report.diagnosisCase)||report.verification.caseId!==input.caseId||
        report.synthetic!==(dataset.synthetic??null)||
        report.provenance!==(dataset.provenance??'unverified-user-json'))return false;
    const queried=new Set(report.queriedMetrics);
    if(report.queriedMetrics.some(metric=>!Object.hasOwn(METRIC_UNITS,metric)))return false;
    const results=report.trace.filter(event=>event.kind==='tool_result').map(event=>event.metric);
    // A last failed follow-up emits a tool_result but does not replace the last accepted batch.
    if(results.length===report.queriedMetrics.length+1&&report.verification.status==='insufficient'&&
        report.verification.reason.startsWith('补查 '+results.at(-1)+' 失败'))results.pop();
    if(!isDeepStrictEqual(results,report.queriedMetrics))return false;
    const source=new Map(dataset.observations.filter(row=>queried.has(row.metric)).map(row=>[row.observationId,row]));
    if(source.size!==report.observations.length)return false;
    for(const row of report.observations){
      if(!isDeepStrictEqual(source.get(row.observationId),row))return false;
      source.delete(row.observationId);
    }
    const {evidence,ranking}=rankCauses(input,report.observations);
    if(!isDeepStrictEqual(evidence,report.evidence)||!isDeepStrictEqual(ranking,report.ranking)||
        !isDeepStrictEqual(summarizeSales(input,report.observations),report.salesSummary)||
        !consistentContext(report))return false;
    const check=verifyConclusion(input,report.observations,evidence,ranking,report.queriedMetrics);
    if(check.status!=='needs_data')return isDeepStrictEqual(check,report.verification);
    // The controller may conservatively stop on a deadline, gate or call limit.
    const final=report.verification;
    return final.status==='insufficient'&&!final.nextQuery&&!final.initialCause&&!final.laterCause&&
      !final.screening&&!final.orderCheck&&!final.timing&&final.salesGap===check.salesGap;
  }catch{return false;}
}
