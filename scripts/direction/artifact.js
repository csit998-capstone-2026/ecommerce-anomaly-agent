// Check self-consistency and the visible job. A file alone cannot authenticate
// its issuer or reconstruct instructions the agent never executed.
export function inspectReport(report,calculate,expected){
  const valid=ok=>{if(!ok)throw Error('报告不完整或与当前任务不一致。请重新下载完整报告。')};
  const label=v=>typeof v==='string'&&v.length<=256&&v.trim().length>0;
  const isList=v=>Array.isArray(v)&&v.length<=30000;
  const d=report?.diagnosisCase,s=report?.salesSummary;
  valid(d?.schemaVersion===1&&s&&label(d.caseId)&&label(d.skuId)&&label(d.storeId));
  const {ranking,verification,observations,queriedMetrics,runId,inputVersion,trace,outcome,evidence}=report;
  valid(/^run-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(runId)&&
    /^[0-9a-f]{64}$/.test(inputVersion)&&label(runId)&&label(inputVersion));
  const day=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\d$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().startsWith(x);
  const {baselineWindow:b,anomalyWindow:a}=d;
  for(const w of [b,a])valid(day(w?.start)&&day(w.end)&&w.start<=w.end);
  valid(b.end<a.start);
  if(expected){
    valid(runId===expected.id&&inputVersion===expected.version&&d.storeId===expected.store&&
      d.skuId===expected.sku&&outcome===expected.outcome&&b.start===expected.before?.start&&
      b.end===expected.before.end&&a.start===expected.after?.start&&a.end===expected.after.end);
  }
  const causes=['stockout','traffic_decline','conversion_decline','price_or_promotion_change'];
  valid(isList(ranking)&&ranking.length===4&&new Set(ranking.map(r=>r?.cause)).size===4&&
    ranking.every(r=>r?.caseId===d.caseId&&causes.includes(r.cause)&&Number.isFinite(r.score)));
  valid(verification?.caseId===d.caseId&&['supported','insufficient','contradicted','needs_data'].includes(verification.status));
  const result=s.gap||s.changeRatio===null?'incomparable':verification.screening?.outcome==='normal'?'normal':
    verification.timing?.outcome==='joint'?'joint':verification.status==='supported'?'investigate':'uncertain';
  valid(result===outcome);
  const fields=['units_sold','paid_orders','visitors','stock_on_hand','price','promotion_active'];
  valid(isList(queriedMetrics)&&queriedMetrics.every(v=>fields.includes(v))&&
    isList(trace)&&trace.at(-1)?.kind==='stop'&&trace.every((e,i)=>e?.step===i+1));
  const actual=trace.filter(e=>e.kind==='tool_result').map(e=>e.metric);
  if(actual.length===queriedMetrics.length+1&&verification.status==='insufficient'&&
    verification.reason?.startsWith('补查 '+actual.at(-1)+' 失败'))actual.pop();
  valid(JSON.stringify(actual)===JSON.stringify(queriedMetrics));
  const queried=new Set(queriedMetrics);
  const ids=new Set(),inside=(v,w)=>v>=w.start&&v<=w.end;
  valid(isList(observations));
  for(const row of observations){
    valid(row&&row.caseId===d.caseId&&row.skuId===d.skuId&&row.storeId===d.storeId&&
      label(row.observationId)&&!ids.has(row.observationId)&&queried.has(row.metric)&&
      day(row.observedDate)&&(inside(row.observedDate,b)||inside(row.observedDate,a)));
    ids.add(row.observationId);
  }
  valid(isList(evidence)&&evidence.every(e=>e?.caseId===d.caseId&&isList(e.observationIds)&&e.observationIds.every(id=>ids.has(id))));
  if(result!=='investigate')return {status:'other'};
  valid(verification.initialCause===undefined||verification.initialCause===ranking[0].cause);
  // Match the evidence partition and signed score used by the current ranker.
  // A complete report has each claim referenced exactly once, with its sign.
  const weights=new Map(causes.map(c=>[c,0]));
  const pending=new Map();
  for(const e of evidence){
    valid(label(e.evidenceId)&&!pending.has(e.evidenceId)&&weights.has(e.cause)&&
      ['supports','contradicts'].includes(e.polarity)&&e.observationIds.length&&
      new Set(e.observationIds).size===e.observationIds.length&&
      [e.strength,e.quality,e.temporalMatch].every(v=>Number.isFinite(v)&&v>=0&&v<=1));
    pending.set(e.evidenceId,e);
    const sign=e.polarity==='supports'?1:-1;
    weights.set(e.cause,weights.get(e.cause)+sign*e.strength*e.quality*e.temporalMatch);
  }
  for(const [i,item] of ranking.entries()){
    const previous=ranking[i-1];
    valid(!previous||previous.score>item.score||previous.score===item.score&&
      causes.indexOf(previous.cause)<causes.indexOf(item.cause));
    valid(item.score===Number(weights.get(item.cause).toFixed(4)));
    for(const [field,sign] of [['supportEvidenceIds','supports'],['contradictionEvidenceIds','contradicts']]){
      valid(isList(item[field]));
      for(const key of item[field]){
        const e=pending.get(key);
        valid(e?.cause===item.cause&&e.polarity===sign);
        pending.delete(key);
      }
    }
  }
  valid(!pending.size&&ranking[0].supportEvidenceIds.length>0);
  const review=calculate(report);
  if(review.status==='ready'){
    const same=(x,y)=>Number.isFinite(x)&&Math.abs(x-y)<=Math.max(1,Math.abs(y))*1e-10;
    const {baseUnits,units}=review.full;
    valid(s.baselineDays===1+(Date.parse(b.end)-Date.parse(b.start))/86400000&&s.anomalyDays===review.days.length);
    valid(same(s.baselineDailyAverage,baseUnits/review.days.length)&&same(s.anomalyDailyAverage,units/review.days.length)&&
      same(s.changeRatio,(units-baseUnits)/baseUnits));
  }
  return review;
}
