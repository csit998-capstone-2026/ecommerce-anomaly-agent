// Counterfactuals use only already published rows. They never receive the
// original dataset and never create, export or return a substitute report.
export function eligibility(r,plan){
  if(!['investigate','uncertain','joint'].includes(r.outcome))return 'screen';
  if(!['units_sold','visitors','stock_on_hand'].every(k=>r.queriedMetrics.includes(k)))return 'unread';
  if(r.observations.length>512)return 'size';
  if(plan.conflictCount)return 'conflict';
  if(plan.bulkRequired||plan.total!==plan.slots.length)return 'incomplete';
  if(plan.total<1||plan.total>6)return 'length';
  const a=r.diagnosisCase.anomalyWindow;
  if(plan.slots.some(x=>x.window!=='anomaly'||x.metric!=='stock_on_hand'||
    !(x.observedDate>=a.start&&x.observedDate<=a.end))||
    new Set(plan.slots.map(x=>x.observedDate)).size!==plan.total)return 'mixed';
  let room=Number.MAX_SAFE_INTEGER;
  for(const row of r.observations)if(row.metric==='stock_on_hand')room-=row.value??0;
  if(room<plan.total)return 'range';
  return 'ok';
}
const failedStock=()=>Error('库存试算与当前报告不一致，请核对版本并重新打开。');
function distinctStock(rows){
  const keys=new Set(rows.flatMap(x=>[x.observationId,x.source]));
  let n=0;
  const next=()=>{while(keys.has('trial-stock-'+n))n++;return 'trial-stock-'+n++};
  return next;
}
export async function simulateStock(api,r){
  const plan=api.buildSupplementPlan(r,r.inputVersion);
  if(eligibility(r,plan)!=='ok')throw failedStock();
  const dates=plan.slots.map(x=>x.observedDate).sort();
  const available=new Set(r.queriedMetrics);
  const blockedMetrics=['units_sold','visitors','paid_orders','stock_on_hand','price','promotion_active']
    .filter(k=>!available.has(k));
  const {schemaVersion,caseId,skuId,storeId,anomalyWindow:{end}}=r.diagnosisCase;
  const makeId=distinctStock(r.observations),source=makeId();
  const additional=dates.map(observedDate=>({schemaVersion,caseId,skuId,storeId,source,observedDate,
    metric:'stock_on_hand',status:'ok',unit:'items',observationId:makeId(),
    sourceUpdatedAt:end+'T22:30:00Z',fetchedAt:end+'T23:00:00Z'}));
  const byMetric=new Map([...available].map(m=>[m,r.observations.filter(x=>x.metric===m)]));
  const actions=[];
  for(let mask=0;mask<2**dates.length;mask++){
    const tools={sourceSlug:m=>'trial-'+m,queryMetric(metric){
      if(!available.has(metric))throw failedStock();
      const rows=structuredClone(byMetric.get(metric));
      if(metric==='stock_on_hand'){
        for(const [n,x] of additional.entries())rows.push({...x,value:mask&(1<<n)?0:1});
      }
      return rows;
    }};
    const result=await api.diagnoseWithTools(structuredClone(r.diagnosisCase),tools,{blockedMetrics,maxRepairRounds:0});
    const steps=result.trace.filter(x=>x.kind==='tool_decision');
    const executed=steps.filter(x=>x.decision==='execute');
    if(result.repairRounds||result.queriedMetrics.length!==executed.length||
      executed.some((x,i)=>!available.has(x.metric)||x.metric!==result.queriedMetrics[i]))throw failedStock();
    const denied=steps.filter(x=>x.decision!=='execute');
    if(denied.length){
      const x=denied[0];
      if(denied.length!==1||steps.at(-1)!==x||x.decision!=='block'||!blockedMetrics.includes(x.metric))throw failedStock();
      actions.push('read:'+x.metric);
    }else{
      const outcome=api.businessOutcome(result);
      const v=result.verification;
      actions.push(outcome==='investigate'?(v.initialCause??result.ranking[0].cause)+(v.laterCause?'+stockout':''):outcome);
    }
  }
  return {actions,dates};
}
export async function reviewStock(api,m){
  if(m.type!=='stock'||!Number.isSafeInteger(m.report?.size)||m.report.size<=0||m.report.size>16*1048576)throw failedStock();
  const r=api.reopen(await api.fileText(m.report));
  if(r.runId!==m.runId||r.inputVersion!==m.inputVersion||
    JSON.stringify(m.slots)!==JSON.stringify(api.buildSupplementPlan(r,r.inputVersion).slots))throw failedStock();
  return simulateStock(api,r);
}
