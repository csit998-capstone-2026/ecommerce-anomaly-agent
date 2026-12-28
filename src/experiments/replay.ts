import { readFile } from 'node:fs/promises';
import { diagnoseWithTools, type DiagnosisReport } from '../agent/diagnose.ts';
import { rankCauses } from '../algorithms/ranking.ts';
import { createJsonReadOnlyTools, validateBusinessDataset, type BusinessDataset } from '../data/json-tools.ts';
import type { Metric } from '../domain/contracts.ts';

const root = new URL('../../data/mock-v1/files/',import.meta.url);
async function sample(module: number) {
  // Never join labels or consult user-uploaded reports for these probes.
  const source = module === 5
    ? JSON.parse(await readFile(new URL('evaluation/commerce.inputs.json',root),'utf8'))
      .find((dataset:BusinessDataset) => dataset.diagnosisCase.caseId === 'c-2292d37c3aea568f')
    : JSON.parse(await readFile(new URL('examples/sample-02.json',root),'utf8'));
  const data = validateBusinessDataset(source);
  if (data.synthetic !== true) throw Error('Unmarked replay input');
  return data;
}

async function retry(data: BusinessDataset, local: boolean) {
  const tools = createJsonReadOnlyTools(data);
  const log: Metric[] = [];
  let injected = false;
  const run = () => diagnoseWithTools(data.diagnosisCase, {
    ...tools,
    queryMetric(metric, signal) {
      log.push(metric);
      if (metric === 'visitors' && !injected) {
        injected = true;
        throw Error('Injected transient visitor timeout for comparison');
      }
      return tools.queryMetric(metric,signal);
    },
  }, { maxRepairRounds: local ? 1 : 0 });
  let report: DiagnosisReport;
  try { report = await run(); }
  catch(error) {
    if (local || !injected || !(error instanceof Error) || !error.message.startsWith('Repair budget exhausted')) throw error;
    report = await run();
  }
  return { reads: log.length, log, preservedSales: report.trace.some(e=>e.preservedTaskIds?.includes('sales')),
    verdict: report.verification.status, cause:report.ranking[0].cause };
}

let cached: Promise<(text: string) => number> | undefined;
export function localTokenizer() {
  cached ??= import('js-tiktoken').then(({getEncoding}) => {
    const encoding = getEncoding('cl100k_base');
    return (text: string) => encoding.encode(text,[],[]).length;
  });
  return cached;
}

async function contextReplay(data: BusinessDataset, budget: number) {
  const count = await localTokenizer();
  const run = async (precise:boolean) => {
    const report = await diagnoseWithTools(data.diagnosisCase, createJsonReadOnlyTools(data), {
      // Keep this comparison isolated to counting. The report selector is measured separately.
      contextStrategy: 'priority', contextWindowTokens: 2048, reservedContextTokens: 2048-budget,
      contextTokenCounter: precise ? count : undefined,
    });
    const full = report.context.items.filter(e=>e.mode==='full').length;
    return { full, summary: report.context.items.length-full, omitted: report.context.omittedIds.length,
      counted: report.context.estimatedTokens, tokens: report.context.items.reduce((n,e)=>n+count(e.text),0) };
  };
  return { budget, encoding:'cl100k_base', before:await run(false), after:await run(true) };
}

async function gate(data: BusinessDataset, condition: string) {
  const tools = createJsonReadOnlyTools(data);
  let reads = 0;
  const report = await diagnoseWithTools(data.diagnosisCase,{
    ...tools,
    sourceState: m => m==='stock_on_hand' && condition==='stale' ? 'stale' : 'healthy',
    queryPolicy: m => ({ businessRisk: m==='stock_on_hand' && condition==='approval' ? 1 : 0.05,
      prerequisiteMet:true }),
    queryMetric(m,signal){ if(m==='stock_on_hand') reads++; return tools.queryMetric(m,signal); },
  });
  const event = report.trace.find(e=>e.kind==='tool_decision' && e.metric==='stock_on_hand');
  if(!event) throw Error('No inventory proposal');
  return { reads, action:event.decision, verdict:report.verification.status };
}

function ranking(data:BusinessDataset, useTemporal:boolean) {
  const {ranking}=rankCauses(data.diagnosisCase,data.observations,{useTemporal});
  return {top:ranking[0].cause,stockout:ranking.find(i=>i.cause==='stockout')!.score,
    traffic:ranking.find(i=>i.cause==='traffic_decline')!.score};
}

async function followup(data:BusinessDataset, useOnsetFollowUp:boolean) {
  const report=await diagnoseWithTools(data.diagnosisCase,createJsonReadOnlyTools(data),{useOnsetFollowUp});
  return { queries:report.queriedMetrics, verdict:report.verification.status, reason:report.verification.reason };
}

export async function replay(module:number, params:URLSearchParams) {
  const args=[...params.entries()];
  if (args.length && (args.length!==1 ||
    !(module===2 && args[0][0]==='budget' && ['32','96','1024'].includes(args[0][1]) ||
      module===3 && args[0][0]==='condition' && ['approval','stale'].includes(args[0][1])))) return null;
  const data=await sample(module);
  const meta={synthetic:true,module,caseId:data.diagnosisCase.caseId};
  switch(module){
    case 1: {
      const before=await retry(data,false), after=await retry(data,true);
      return {...meta,before,after,sameVerdict:before.verdict===after.verdict && before.cause===after.cause};
    }
    case 2: return {...meta,...await contextReplay(data,Number(params.get('budget')??96))};
    case 3: {
      const condition=params.get('condition')??'stale';
      return {...meta,condition,before:await gate(data,'healthy'),after:await gate(data,condition)};
    }
    case 4: return {...meta,before:ranking(data,false),after:ranking(data,true)};
    case 5: return {...meta,before:await followup(data,false),after:await followup(data,true)};
    default: return null;
  }
}
