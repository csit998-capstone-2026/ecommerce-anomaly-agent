import { isDeepStrictEqual } from 'node:util';
import { recommendation, type AgentTraceEvent, type DiagnosisReport } from '../agent/diagnose.ts';
import { summarizeSales,verifyConclusion } from '../algorithms/verification.ts';
import { rankCauses } from '../algorithms/ranking.ts';
import { selectReportContext } from '../algorithms/report-budget.ts';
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

type Counter=(text:string)=>number;
export function publicationAudit(counter?:Counter){
  // A shared cache for generation and the second check, scoped to this job only.
  const seen=new Map<string,number>();
  const trace:AgentTraceEvent[]=[];
  const count=counter?(text:string)=>{
    if(!seen.has(text))seen.set(text,counter(text));
    return seen.get(text)!;
  }:undefined;
  return {
    count,
    observe(event:AgentTraceEvent){trace.push(structuredClone(event))},
    accepts(input:BusinessDataset,report:DiagnosisReport){
      return isDeepStrictEqual(trace,report.trace)&&sameSnapshot(input,report,count);
    },
  };
}

function consistentContext(report:DiagnosisReport,counter?:Counter){
  const {context,contextBudgetTokens:limit,tokenAccounting,evidence,ranking,verification}=report;
  // The service reserves 15,360 of 16,384 tokens. Installed adapters may use a smaller window.
  if(!Number.isSafeInteger(limit)||limit<0||limit>1024||
      tokenAccounting!==(counter?'provided-counter':'heuristic'))return false;
  const selected=selectReportContext(evidence,{lead:ranking[0]?.cause,later:verification.laterCause},limit,counter);
  if(!isDeepStrictEqual(context,selected))return false;
  const total=selected.items.reduce((sum,v)=>sum+v.estimatedTokens,0);
  return total<=limit&&total===context.estimatedTokens;
}

/** Rebuild business decisions over the exact delivered rows. This deliberately
 * does not contact an adapter or run the Agent a second time. */
export function sameSnapshot(dataset:BusinessDataset,report:DiagnosisReport,counter?:Counter): boolean {
  try{
    const input=dataset.diagnosisCase;
    if(!isDeepStrictEqual(input,report.diagnosisCase)||report.verification.caseId!==input.caseId||
        report.synthetic!==(dataset.synthetic??null)||
        report.provenance!==(dataset.provenance??'unverified-user-json'))return false;
    if(report.trace.some((event,i)=>event.step!==i+1)||report.trace.at(-1)?.kind!=='stop'||
        report.trace.at(-2)?.kind!=='context'||report.trace.filter(v=>v.kind==='repair').length!==report.repairRounds)
      return false;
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
        !consistentContext(report,counter)||report.recommendation!==recommendation(report.verification,ranking))return false;
    const check=verifyConclusion(input,report.observations,evidence,ranking,report.queriedMetrics);
    if(check.status!=='needs_data')return isDeepStrictEqual(check,report.verification);
    // The controller may conservatively stop on a deadline, gate or call limit.
    const final=report.verification;
    return final.status==='insufficient'&&!final.nextQuery&&!final.initialCause&&!final.laterCause&&
      !final.screening&&!final.orderCheck&&!final.timing&&final.salesGap===check.salesGap;
  }catch{return false;}
}
