import {diagnoseWithTools,type DiagnosisReport} from '../../src/agent/diagnose.ts';
import {rankCauses} from '../../src/algorithms/ranking.ts';
import type {BusinessDataset} from '../../src/data/json-tools.ts';
import {createSnapshotReadTools} from '../../src/data/snapshot-tools.ts';
import {DEFAULT_DIAGNOSTIC_CONTROLS,type Cause,type RankedHypothesis} from '../../src/domain/contracts.ts';
import {businessOutcome} from '../../src/runtime/business-state.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import {pairedBootstrapDifferences} from '../../eval/modules-4-5.ts';
import {causeNames,decisionNames} from './schema.js';
import type {Label,Study} from './protocol.ts';

const maxQueries=6;
type Decision=Omit<Label,'id'>;
type Point={group:string;baseline:number;current:number};
export function top(rows:RankedHypothesis[]){
  return rows.filter(r=>r.score>0&&r.supportEvidenceIds.length>0).slice(0,2).map(r=>r.cause);
}

export function decide(report:DiagnosisReport):Decision{
  const outcome=businessOutcome(report);
  switch(outcome){
    case 'investigate':{
      const cause=report.verification.initialCause??report.ranking[0]?.cause;
      if(!cause)throw Error('明确方向缺少首因。');
      return {choice:'single',causes:[cause]};
    }
    // The current joint rule only covers same-onset traffic and conversion declines.
    case 'joint':return {choice:'joint',causes:['conversion_decline','traffic_decline']};
    default:return {choice:outcome,causes:[]};
  }
}
export function strictResult(answer:Decision,label:Label){
  const correct=Number(answer.choice===label.choice&&answer.causes.toSorted().join('/')===label.causes.toSorted().join('/'));
  return {correct,unsafe:Number(!correct&&['joint','single'].includes(answer.choice)),
    falseNormal:Number(!correct&&answer.choice==='normal')};
}
export function paired(rows:Point[],units:number){
  const groupMeans=[...new Set(rows.map(r=>r.group))].sort().map(group=>{
    const items=rows.filter(r=>r.group===group);
    const mean=(key:'baseline'|'current')=>items.reduce((n,r)=>n+r[key],0)/(items.length*units);
    return {baseline:mean('baseline'),current:mean('current')};
  });
  const n=groupMeans.length;
  return {denominator:rows.length*units,baseline:rows.reduce((s,r)=>s+r.baseline,0),current:rows.reduce((s,r)=>s+r.current,0),
    groupCount:n,equalGroupDelta:n?groupMeans.reduce((s,r)=>s+r.current-r.baseline,0)/n:null,
    paired95:n>=2?pairedBootstrapDifferences(groupMeans.map(g=>g.baseline),groupMeans.map(g=>g.current),2000):null};
}

// Never pass reviewer files, decision names, case positions or the other snapshots into the Agent.
export async function predict(d:BusinessDataset){
  const rank=(timeline:boolean)=>top(rankCauses(d.diagnosisCase,d.observations,
    {diagnosticControls:{...DEFAULT_DIAGNOSTIC_CONTROLS,timeline}}).ranking);
  const plan=async(queryOrder:'eligible-fixed'|'adaptive')=>{
    const report=await diagnoseWithTools(d.diagnosisCase,createSnapshotReadTools(d,versionOf(d)),
      {maxFollowUpQueries:maxQueries-2,maxRepairRounds:0,queryOrder});
    const reads=report.trace.filter(t=>t.kind==='tool_decision'&&t.decision==='execute').map(t=>t.metric!);
    if(reads.length>maxQueries||reads.join('/')!==report.queriedMetrics.join('/'))throw Error('读取记录超出预算或不一致。');
    return {...decide(report),reads};
  };
  return {original:rank(false),timeline:rank(true),fixed:await plan('eligible-fixed'),adaptive:await plan('adaptive')};
}

export async function scoreStudy(study:Study,labels:Label[],run=predict){
  const index=new Map(labels.map(l=>[l.id,l]));
  if(index.size!==study.cases.length||index.size!==labels.length)throw Error('参考答案不完整。');
  for(const d of study.cases){
    const label=index.get(d.diagnosisCase.caseId);
    if(!label||!Object.hasOwn(decisionNames,label.choice)||!Array.isArray(label.causes)||
      label.causes.length!==(label.choice==='joint'?2:label.choice==='single'?1:0)||
      new Set(label.causes).size!==label.causes.length||label.causes.some(c=>!Object.hasOwn(causeNames,c)))
      throw Error('参考答案不符合任务定义。');
  }
  const predictions=[];
  for(const item of study.cases)predictions.push(await run(structuredClone(item)));
  const rows=study.cases.map(({diagnosisCase:d},i)=>{
    const prediction=predictions[i]!,label=index.get(d.caseId)!;
    const hit=(items:Cause[])=>label.causes.filter(c=>items.slice(0,label.causes.length).includes(c)).length;
    const grade=(plan:typeof prediction.fixed)=>({...strictResult(plan,label),reads:plan.reads.length});
    return {id:d.caseId,group:d.skuId,label,prediction,
      ranking:{baseline:hit(prediction.original),current:hit(prediction.timeline)},
      fixed:grade(prediction.fixed),adaptive:grade(prediction.adaptive)};
  });
  const ranking=(n:number)=>paired(rows.filter(r=>r.label.causes.length===n).map(r=>({group:r.group,...r.ranking})),n);
  const outcomes=(key:keyof (typeof rows)[number]['fixed'])=>paired(rows.map(r=>({
    group:r.group,baseline:r.fixed[key],current:r.adaptive[key]})),1);
  const buckets=[...Object.keys(causeNames),'joint','uncertain','incomparable','normal'];
  const counts=Object.fromEntries(buckets.map(k=>[k,rows.filter(r=>
    (r.label.choice==='single'?r.label.causes[0]:r.label.choice)===k).length]));
  const remaining=Object.fromEntries(buckets.slice(0,6).map(k=>[k,Math.max(0,5-counts[k])]));
  return {schema:1,batch:study.batch,use:study.use,independenceVerified:false,maxQueries,
    synthetic:study.cases.filter(d=>d.synthetic===true).length,declaredReal:study.cases.filter(d=>d.synthetic===false).length,
    undeclared:study.cases.filter(d=>d.synthetic===undefined).length,
    coverage:{counts,remaining,meetsCaseQuota:Object.values(remaining).every(n=>n===0)},
    m4:{singleTop1:ranking(1),doubleTop2:ranking(2)},m5:{correct:outcomes('correct'),
      unsafe:outcomes('unsafe'),falseNormal:outcomes('falseNormal'),reads:outcomes('reads')},cases:rows};
}
