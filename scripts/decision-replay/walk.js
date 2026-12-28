// Reconstruct the ordinary read-only path from published observations, with no
// ability to request the file, tenant or credentials from which they came.
const walkError=()=>Error('无法用已读记录复算这份报告的执行过程。请核对当前版本或返回原报告。');
const ensureWalk=value=>{if(!value)throw walkError()};
const asSent=x=>JSON.parse(JSON.stringify(x));
function identical(a,b){
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&identical(a[k],b[k]));
}
function auditDecision(log,expected){
  ensureWalk(log.length===expected.length);
  for(const [i,raw] of log.entries()){
    const recorded=expected[i],event=asSent(raw);
    // reopen verified the exact context summary and its retained text. A
    // separate tokenizer might have charged different amounts.
    if(event.kind==='context')event.detail=recorded.detail;
    ensureWalk(identical(event,recorded));
  }
}
async function replayLog(api,r,byMetric){
  ensureWalk(!r.repairRounds&&r.queriedMetrics.length>=2&&r.queriedMetrics.length<=6);
  const declaration=r.sourceDeclaration;
  const tools=api.createSnapshotReadTools({diagnosisCase:r.diagnosisCase,observations:r.observations,
    ...r.synthetic!==null&&{synthetic:r.synthetic},
    ...declaration.provenance!==null&&{provenance:declaration.provenance}},r.inputVersion);
  const accepted=[];
  let denied=false;
  for(const route of tools.routing.routes){
    const origin=route.adapter.queryMetric;
    route.adapter.queryMetric=(metric,signal)=>{
      if(denied||!byMetric.has(metric)||metric!==r.queriedMetrics[accepted.length]){
        denied=true;throw walkError();
      }
      accepted.push(metric);
      return origin(metric,signal);
    };
  }
  const rep=await api.diagnoseWithTools(r.diagnosisCase,tools,{
    synthetic:r.synthetic??undefined,provenance:r.provenance,contextWindowTokens:r.contextBudgetTokens+15360
  });
  ensureWalk(!denied&&identical(accepted,r.queriedMetrics));
  auditDecision(rep.trace,r.trace);
  for(const k of ['observations','queriedMetrics','repairRounds','ranking','evidence','salesSummary',
    'verification','recommendation','contextBudgetTokens'])ensureWalk(identical(asSent(rep[k]),r[k]));
  if(r.tokenAccounting==='heuristic')ensureWalk(identical(asSent(rep.context),r.context));
  return rep.trace.filter(e=>e.kind==='tool_decision');
}
function factorCard(candidate,evidence,modes,prior){
  const facts=[];
  let sum=0;
  for(const x of evidence){
    if(x.cause!==candidate.cause)continue;
    const sign=x.polarity==='supports'?1:-1;
    const impact=sign*x.strength*x.quality*x.temporalMatch;
    sum+=impact;
    facts.push({sign,strength:x.strength,quality:x.quality,time:x.temporalMatch,delta:impact,
      day:x.eventDay??null,onset:x.salesDropDay??null,count:x.observationIds.length,
      note:x.explanation,inContext:modes?modes.get(x.evidenceId)??'omitted':null});
  }
  const {cause,score,missingMetrics}=candidate;
  const total=Number(sum.toFixed(4)),limited=total>0&&score===0;
  ensureWalk(score===total||limited);
  const prev=prior?.candidates?.find(x=>x.cause===cause);
  return {cause,facts,score,total,limited,missing:missingMetrics,
    change:prev?Number((score-prev.score).toFixed(4)):null};
}
function reading(api,d,rows,repeat){
  const {metric,route,decision}=d;
  ensureWalk(decision==='execute'&&route.kind==='index'&&!route.fallback&&route.cost===rows.length+1);
  let zero=0,stale=0,missing=0,failed=0;
  for(const row of rows){
    if(row.status==='error')failed++;
    else if(row.value===null||row.status!=='ok')missing++;
    else if(api.predatesObservedDay(row))stale++;
    else if(row.value===0)zero++;
  }
  return {metric,repeat,count:rows.length,zero,stale,missing,failed,quote:route.cost,route:route.kind};
}

function prefixes(api,r,byMetric,decisions){
  const {diagnosisCase:d,queriedMetrics:sequence}=r;
  const rounds=[],seen=[],modes=new Map(r.context.items.map(x=>[x.id,x.mode]));
  let retained=[],reads=[],total=0,estimate=0;
  for(const [i,metric] of sequence.entries()){
    const batch=byMetric.get(metric);
    const read=reading(api,decisions[i],batch,seen.includes(metric));
    ensureWalk(read.metric===metric);
    reads.push(read);seen.push(metric);
    total+=read.count;estimate+=read.quote;
    retained=retained.filter(x=>x.metric!==metric).concat(batch);
    if(!i)continue;
    const last=i===sequence.length-1,prior=rounds.at(-1);
    const {evidence,ranking}=api.rankCauses(d,retained);
    const salesSummary=api.summarizeSales(d,retained);
    const verdict=api.verifyConclusion(d,retained,evidence,ranking,seen);
    const stop=last&&verdict.status==='needs_data';
    if(!last)ensureWalk(verdict.status==='needs_data'&&verdict.nextQuery?.metric===sequence[i+1]);
    if(stop)ensureWalk(i===5&&r.verification.status==='insufficient');
    if(last&&!stop)ensureWalk(identical(asSent(verdict),r.verification));
    const final=stop?r.verification:verdict;
    const outcome=api.businessOutcome({verification:final,salesSummary});
    if(last)ensureWalk(outcome===r.outcome);
    const lead=outcome==='investigate'?(final.initialCause??ranking[0].cause):null;
    const candidates=['normal','incomparable'].includes(outcome)?[]:
      ranking.map(item=>factorCard(item,evidence,last?modes:null,prior));
    rounds.push({reads,retained:retained.length,status:final.status,reason:final.reason,
      next:last?null:sequence[i+1],lead,later:final.laterCause??null,stop,candidates});
    reads=[];
  }
  ensureWalk(rounds.length&&retained.length===r.observations.length);
  return {rounds,totals:{reads:sequence.length,repairs:0,rows:total,estimate,retained:retained.length}};
}
export async function walkReport(api,m){
  try{
    ensureWalk(m.type==='walk'&&m.file instanceof Blob&&m.file.size>0&&m.file.size<=16*1048576);
    const r=api.reopen(await api.fileText(m.file));
    ensureWalk(r.runId===m.runId&&r.inputVersion===m.inputVersion);
    const d=r.diagnosisCase;
    ensureWalk(identical(m.scope,{store:d.storeId,sku:d.skuId,before:d.baselineWindow,after:d.anomalyWindow,outcome:r.outcome}));
    const byMetric=new Map(r.queriedMetrics.map(k=>[k,[]]));
    for(const row of r.observations)byMetric.get(row.metric).push(row);
    const decisions=await replayLog(api,r,byMetric);
    const {items,estimatedTokens,omittedIds}=r.context,full=items.filter(x=>x.mode==='full').length;
    return {runId:r.runId,inputVersion:r.inputVersion,outcome:r.outcome,
      context:{account:r.tokenAccounting,charge:estimatedTokens,limit:r.contextBudgetTokens,full,
        short:items.length-full,omitted:omittedIds.length},
      ...prefixes(api,r,byMetric,decisions)};
  }catch{throw walkError()}
}
