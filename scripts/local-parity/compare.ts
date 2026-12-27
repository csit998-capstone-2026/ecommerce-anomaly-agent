import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {versionOf} from '../../src/runtime/requests.ts';
import {publicMatch} from '../../src/runtime/public-versions.ts';
import {dailyProjection,describeFigure} from '../../src/runtime/measurements.ts';
import {predatesObservedDay} from '../../src/algorithms/daily-observations.ts';

export const questions=['两期日均销量变化多少？','访客流量下降的证据有哪些？','那反证呢？',
  '缺货和访客流量下降，哪个更能解释销量下降？','支付转化下降的依据是什么？','价格和促销有哪些变化？',
  '还缺哪些数据？','下一步应该做什么？'];
export const digest=(v:unknown)=>hash('sha256',JSON.stringify(v));
const wire=(v:unknown)=>JSON.parse(JSON.stringify(v));
const bot=(k:string)=>/^run-[a-f0-9-]{36}$/.test(k);
const names=(r:any):string[]=>r.context.items.map((x:any)=>x.id);
const visible=(r:any)=>r.verification.screening?[]:r.evidence.filter((e:any)=>names(r).includes(e.evidenceId));
const codes=(r:any)=>r.context.items.map((x:any)=>[x.id,x.mode]);

function normalized(report:any){
  const {runId,localEdition,...fields}=report;
  assert.ok(bot(runId));
  return fields;
}
function core(report:any){
  const {context,tokenAccounting,trace,...fields}=normalized(report);
  assert.equal(trace.filter((e:any)=>e.kind==='context').length,1);
  return {...fields,trace:trace.map(({detail,...e}:any)=>e.kind==='context'?e:{detail,...e})};
}

function answers(r:any,list:any[],http=false){
  assert.equal(list.length,questions.length);
  const allowed=new Set(visible(r).map((x:any)=>x.evidenceId));
  return list.map((a,i)=>{
    const {runId,inputVersion,topic,...rest}=a;
    assert.deepEqual([runId,inputVersion],http?[r.runId,r.inputVersion]:[undefined,undefined]);
    assert.equal(a.mode,'local-report');
    assert.ok(a.answer.trim()&&Array.isArray(a.referenceIds)&&a.referenceIds.every((id:string)=>allowed.has(id)));
    assert.equal(new Set(a.referenceIds).size,a.referenceIds.length);
    if(a.continued){
      assert.equal(i,2);assert.ok(topic);assert.deepEqual(topic,list[i-1].topic);
    }
    if(!topic)return rest;
    assert.equal(topic.runId,r.runId);assert.equal(topic.inputVersion,r.inputVersion);
    const {runId:used,...part}=topic;
    return {...rest,topic:part};
  });
}

function displayed(block:any,r:any,expect:'diagnosed'|'archive',replies:any[]){
  const {view:v}=block;
  assert.equal(v.phase,expect);
  if(expect==='diagnosed')assert.ok(Number.isSafeInteger(v.duration)&&v.duration>=0);
  else{
    assert.deepEqual(block.progress,[]);assert.equal(v.duration,null);
    assert.equal(block.badOrigin,true);assert.equal(block.matched,true);
  }
  assert.deepEqual(answers(r,block.answers),replies);
  const ids=visible(r);
  assert.deepEqual(v.evidence,wire(ids.map((x:any)=>({id:x.evidenceId,cause:x.cause,
    against:x.polarity==='contradicts',text:x.explanation,date:x.eventDay,count:x.observationIds.length,drop:x.salesDropDay}))));
  assert.deepEqual(block.rows.map(([id]:any)=>id),ids.map((x:any)=>x.evidenceId));
  let selectedRows=0;
  for(const [i,e] of ids.entries()){
    const ref=block.rows[i][1];
    assert.equal(ref.length,e.observationIds.length);
    const source=r.observations.flatMap((x:any,k:number)=>e.observationIds.includes(x.observationId)?[{
      row:k+1,date:x.observedDate,metric:x.metric,value:x.value,state:x.status,stale:predatesObservedDay(x),
      source:x.source,updated:x.sourceUpdatedAt
    }]:[]).sort((a:any,b:any)=>a.date.localeCompare(b.date)||a.row-b.row);
    assert.deepEqual(ref,source);
    selectedRows+=source.length;
  }
  const daily=dailyProjection(r.observations).series.map(x=>({
    date:x.date,sales:x.units_sold??null,stock:x.stock_on_hand??null,people:x.visitors??null,
    salesState:x.metricStates.units_sold,stockState:x.metricStates.stock_on_hand,peopleState:x.metricStates.visitors
  }));
  const stages=r.trace.map(({kind,metric,decision}:any)=>({kind,metric,decision}));
  const required=wire({
    runId:r.runId,inputVersion:r.inputVersion,scope:r.diagnosisCase,synthetic:r.synthetic,
    catalog:r.sourceDeclaration.catalogMatch??null,fromOffline:!!r.localEdition,revision:false,
    outcome:r.outcome,lead:r.outcome==='investigate'?(r.verification.initialCause??r.ranking[0].cause):null,
    later:r.verification.laterCause??null,reason:r.verification.reason,action:r.recommendation,
    summary:r.salesSummary,daily,reads:r.queriedMetrics,stages,repairs:r.repairRounds,accounting:r.tokenAccounting,
    limit:r.contextBudgetTokens,estimatedTokens:r.context.estimatedTokens,kept:r.context.items.length,
    omitted:r.context.omittedIds.length,full:r.context.items.filter((x:any)=>x.mode==='full').length,
    quality:Object.entries(r.figures).map(([metric,x]:any)=>({metric,state:x.state,description:describeFigure(r.figures,metric)})),
    coverage:r.observations.length,ranks:r.ranking.map((x:any)=>({cause:x.cause,score:x.score,
      pros:x.supportEvidenceIds.length,cons:x.contradictionEvidenceIds.length}))
  });
  for(const [k,value] of Object.entries(required))assert.deepEqual(v[k],value,'Display mismatch at '+k);
  return selectedRows;
}

export const fresh=()=>({pairs:0,confirmations:0,reopens:0,rejectedOrigins:0,rejectedReports:0,
  reads:0,repeatedReads:0,repairs:0,screened:0,questions:0,continued:0,
  references:0,selectedRows:0,countedRefs:0,countedRows:0,
  estimatedTokens:0,countedTokens:0,estimatedKept:0,countedKept:0,estimatedOmitted:0,countedOmitted:0,
  costChanged:0,modeOrOrderChanged:0,setChanged:0,replyChanged:0,reportChanged:0});
export type Counts=ReturnType<typeof fresh>;
export function merge(target:Counts,part:Counts){
  for(const k of Object.keys(target) as (keyof Counts)[])target[k]+=part[k];
}
export function verifyPair({h,c,file,input}:any){
  const version=versionOf(input),r=file.report,t=fresh();
  assert.equal(file.confirmed,true);assert.equal(file.rejected,true);assert.deepEqual(file.original,input);
  assert.deepEqual(file.progress,wire(r.trace.map(({step,kind,metric}:any)=>({step,kind,metric}))));
  assert.equal(new Set([r.runId,h.report.runId,c.report.runId]).size,3);
  assert.equal(r.localEdition,'single-file-v1');
  assert.ok(!('localEdition' in h.report)&&!('localEdition' in c.report));
  assert.equal(r.tokenAccounting,'heuristic');assert.equal(c.report.tokenAccounting,'provided-counter');
  assert.deepEqual(normalized(r),normalized(h.report));
  assert.deepEqual(core(r),core(c.report));
  assert.deepEqual(r.diagnosisCase,input.diagnosisCase);assert.equal(r.inputVersion,version);
  assert.deepEqual(r.sourceDeclaration,{synthetic:input.synthetic??null,provenance:input.provenance??null,
    authenticated:false,...publicMatch(version)});
  const ha=answers(h.report,h.answers,true),ca=answers(c.report,c.answers,true);
  const seen=displayed(file.live,r,'diagnosed',ha);
  assert.equal(seen,displayed(file.saved,r,'archive',ha));
  const {duration,phase,...one}=file.live.view;
  const {duration:ignored,phase:past,...two}=file.saved.view;
  assert.deepEqual(one,two);
  const other=displayed(file.counter,c.report,'archive',ca);
  const a=r.context,b=c.report.context;
  const changed=ha.filter((v:any,i:number)=>!same(v,ca[i])).length;
  const reads=r.queriedMetrics.length;
  Object.assign(t,{pairs:1,confirmations:2,reopens:2,rejectedOrigins:2,rejectedReports:1,
    reads,repeatedReads:reads-new Set(r.queriedMetrics).size,repairs:r.repairRounds,
    screened:Number(!!r.verification.screening),questions:ha.length,continued:ha.filter((x:any)=>x.continued).length,
    references:visible(r).length,selectedRows:seen,countedRefs:visible(c.report).length,countedRows:other,
    estimatedTokens:a.estimatedTokens,countedTokens:b.estimatedTokens,estimatedKept:a.items.length,countedKept:b.items.length,
    estimatedOmitted:a.omittedIds.length,countedOmitted:b.omittedIds.length,
    costChanged:Number(a.estimatedTokens!==b.estimatedTokens),modeOrOrderChanged:Number(!same(codes(r),codes(c.report))),
    setChanged:Number(!same(names(r).sort(),names(c.report).sort())),replyChanged:changed,reportChanged:Number(changed>0)});
  return {totals:t,id:digest([version,normalized(r),normalized(c.report),ha,ca,t])};
}
