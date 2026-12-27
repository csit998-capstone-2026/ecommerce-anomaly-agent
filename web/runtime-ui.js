import {outcomeLabels} from './business-view.js';

export function publicSnapshot(data) {
  return data?.sourceDeclaration?.catalogMatch==='uci-online-retail-201109';
}
function sameDeclaration(a,b) {
  return ['authenticated','synthetic','provenance','catalogMatch'].every(k=>a?.[k]===b?.[k]);
}
const runKey=/^run-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Admission responses have no report yet. Bind them to the original
// submission before trusting their task ID, even if the user changed files.
export function matchesAdmission(row,scope,version,policy='fresh',parent=null){
  if(!scope||!row||!runKey.test(row.runId)||row.statusUrl!=='/api/runs/'+row.runId||
     typeof row.replayed!=='boolean'||row.inputVersion!==version||
     !['queued','running','completed','failed','cancelled'].includes(row.status)||
     ['caseId','storeId','skuId'].some(key=>!row[key]||row[key]!==scope[key]))return false;
  if(parent){
    if(row.parentRunId!==parent.runId||row.revisionNumber!==(parent.revisionNumber??0)+1)return false;
  }else if(row.parentRunId!==undefined||row.revisionNumber!==undefined)return false;
  if(row.reuse===undefined)return true;
  if(policy!=='reuse'||parent||row.shared!==true||row.replayed)return false;
  return row.reuse==='report'?row.status==='completed':
    row.reuse==='active'&&['queued','running'].includes(row.status);
}
function validChanges(changes,scope){
  if(!Array.isArray(changes)||!changes.length||changes.length>60)return false;
  const keys=new Set();
  for(const slot of changes){
    const day=slot?.observedDate;
    if(!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||
       new Date(day).toISOString().slice(0,10)!==day||!Object.hasOwn(names,slot.metric))return false;
    const window=slot.window==='baseline'?scope?.baselineWindow:slot.window==='anomaly'?scope?.anomalyWindow:null;
    if(!window||day<window.start||day>window.end)return false;
    keys.add(day+'|'+slot.metric);
  }
  return keys.size===changes.length;
}
export function revisionAnchor(run){
  const {runId,inputVersion,revisionNumber=0,storeId,skuId,caseId,outcome}=run;
  return {runId,inputVersion,revisionNumber,storeId,skuId,caseId,outcome,
    changeRatio:run.report.salesSummary.changeRatio,missing:run.supplementPlan?.total,
    slots:(run.supplementPlan?.slots??[]).map(slot=>slot.observedDate+'|'+slot.metric)};
}
function fromParent(run,parent){
  if(run.parentRunId!==parent.runId||run.revisionNumber!==parent.revisionNumber+1||
      ['caseId','storeId','skuId'].some(key=>run[key]!==parent[key]))return false;
  if(run.status!=='completed')return true;
  const rev=run.report.revision,prev=rev.previous;
  return rev.parentVersion===parent.inputVersion&&prev.changeRatio===parent.changeRatio&&
    prev.outcome===parent.outcome&&prev.missing===parent.missing&&
    rev.changes.every(slot=>parent.slots.includes(slot.observedDate+'|'+slot.metric));
}
function revisionMatches(run){
  const {parentRunId,revisionNumber,successorRunId}=run;
  if(successorRunId!==undefined&&(!runKey.test(successorRunId)||successorRunId===run.runId||successorRunId===parentRunId))return false;
  const link=run.report?.revision;
  if(parentRunId===undefined)return revisionNumber===undefined&&link===undefined;
  if(!runKey.test(parentRunId)||parentRunId===run.runId||!Number.isSafeInteger(revisionNumber)||revisionNumber<1)return false;
  if(run.status!=='completed')return link===undefined;
  return link?.parentRunId===parentRunId&&link.sequence===revisionNumber&&
    /^[0-9a-f]{64}$/.test(link.parentVersion)&&link.parentVersion!==run.inputVersion&&
    Object.hasOwn(outcomeLabels,link.previous?.outcome)&&
    (link.previous.changeRatio===null||Number.isFinite(link.previous.changeRatio))&&
    Number.isSafeInteger(link.previous.missing)&&validChanges(link.changes,run.report.diagnosisCase)&&
    link.previous.missing>=link.changes.length;
}

// HTTP returns the report and a presentation of the same immutable snapshot.
// Object order is cosmetic, while array order is meaningful for ranking and links.
function sameData(a,b,level=0){
  if(a===b)return true;
  if(level>48||!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  if(Array.isArray(a))return a.length===b.length&&a.every((v,i)=>sameData(v,b[i],level+1));
  const fields=Object.keys(a);
  return fields.length===Object.keys(b).length&&fields.every(k=>Object.hasOwn(b,k)&&sameData(a[k],b[k],level+1));
}

export function samePublication(first,next){
  // Successors, sharing, queue information and request timings may evolve during a refresh.
  return ['runId','inputVersion','status','report','dashboard','supplementPlan','parentRunId','revisionNumber','progress','integrity','readTrail']
    .every(k=>sameData(first?.[k],next?.[k]));
}

const missingNames={units_sold:'商品销量',visitors:'访客流量',paid_orders:'支付订单',
  stock_on_hand:'可售库存',price:'商品价格',promotion_active:'促销状态'};
const subjects=['stockout','traffic_decline','conversion_decline','price_or_promotion_change'];
const inWindow=(w,date)=>!!w&&date>=w.start&&date<=w.end;
function gapExplanation(r,h){
  if(!h.missingMetrics.length)return '暂无可用证据';
  const pending=h.missingMetrics.filter(m=>!r.queriedMetrics.includes(m));
  const missing=h.missingMetrics.filter(m=>r.queriedMetrics.includes(m));
  const {baselineWindow,anomalyWindow}=r.diagnosisCase;
  if(h.cause==='conversion_decline'&&['paid_orders','visitors'].every(m=>missing.includes(m)&&
    [baselineWindow,anomalyWindow].every(w=>r.observations.some(o=>o.metric===m&&o.status==='ok'&&
      o.value!==null&&inWindow(w,o.observedDate)&&
      (o.sourceUpdatedAt===null||Date.parse(o.sourceUpdatedAt)>=Date.parse(o.observedDate)))))){
    return '支付订单与非零访客记录在至少一期内无法按日配对';
  }
  const hint=(prefix,metrics)=>metrics.length?prefix+metrics.map(m=>missingNames[m]).join('、'):'';
  return [hint('本次未查询',pending),hint('仍需核对',missing)].filter(Boolean).join('。');
}

const units={units_sold:'items',paid_orders:'orders',visitors:'visitors',stock_on_hand:'items',price:'CNY',promotion_active:'flag'};
const nonempty=x=>typeof x==='string'&&!!x.trim();
const validDate=day=>typeof day==='string'&&/^\d{4}-\d\d-\d\d$/.test(day)&&
  Number.isFinite(Date.parse(day))&&new Date(day).toISOString().slice(0,10)===day;
const timestamp=t=>typeof t==='string'&&validDate(t.slice(0,10))&&
  /^.{10}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(t)
    ?Date.parse(t):NaN;
function validRecord(o){
  if(o?.schemaVersion!==1||!nonempty(o.source)||!nonempty(o.observationId)||
      !known(units,o.metric)||o.unit!==units[o.metric]||!validDate(o.observedDate))return false;
  const fetched=timestamp(o.fetchedAt);
  if(!Number.isFinite(fetched)||o.sourceUpdatedAt!==null&&!(timestamp(o.sourceUpdatedAt)<=fetched))return false;
  if(o.status==='missing'||o.status==='error')return o.value===null&&(o.status==='missing'||nonempty(o.error));
  if(o.status!=='ok'||o.sourceUpdatedAt===null||!Number.isFinite(o.value)||o.value<0)return false;
  return o.metric==='price'||(o.metric==='promotion_active'?[0,1].includes(o.value):natural(o.value));
}

// Only the raw observations are shared by the chart and the source table.
// Reconcile them before enabling either. A stale row never votes on a daily value.
function alignedObservations(r,board){
  const {diagnosisCase:c,observations,queriedMetrics}=r;
  if(c.schemaVersion!==1||![c.caseId,c.skuId,c.storeId].every(nonempty)||
      ![c.baselineWindow,c.anomalyWindow].every(w=>validDate(w?.start)&&validDate(w.end)&&w.start<=w.end)||
      c.baselineWindow.end>=c.anomalyWindow.start||!Array.isArray(board.series)||!Array.isArray(board.sources))return null;
  const days=new Map(),sources=new Map(),points=new Set();
  for(const o of observations){
    const key=o?.metric,day=o?.observedDate;
    if(!validRecord(o)||points.has(o.observationId)||o.caseId!==c.caseId||o.storeId!==c.storeId||o.skuId!==c.skuId||
        !queriedMetrics.includes(key)||!inWindow(c.baselineWindow,day)&&!inWindow(c.anomalyWindow,day))return null;
    points.add(o.observationId);
    const sourceKey=JSON.stringify([o.source,key]);
    if(!sources.has(sourceKey))sources.set(sourceKey,{source:o.source,metric:key,records:0,missing:0,error:0,
      stale:0,conflicts:0,latestUpdate:null});
    const group=sources.get(sourceKey);
    group.records++;
    if(o.sourceUpdatedAt&&(!group.latestUpdate||Date.parse(group.latestUpdate)<Date.parse(o.sourceUpdatedAt)))
      group.latestUpdate=o.sourceUpdatedAt;
    if(!days.has(day))days.set(day,new Map());
    const byMetric=days.get(day);
    if(!byMetric.has(key))byMetric.set(key,{value:null,stale:false,missing:false,error:false,conflict:false,groups:[]});
    const entry=byMetric.get(key);
    if(o.status==='ok'&&Date.parse(o.sourceUpdatedAt)<Date.parse(day)){
      group.stale++;entry.stale=true;
      continue;
    }
    entry.groups.push(group);
    if(o.status!=='ok'){
      group[o.status]++;entry[o.status]=true;
    }else if(entry.value===null)entry.value=o.value;
    else if(entry.value!==o.value)entry.conflict=true;
  }
  if(days.size!==board.series.length||sources.size!==board.sources.length)return null;
  let previous='';
  for(const row of board.series){
    const date=row?.date;
    if(date<=previous||!days.has(date))return null;
    previous=date;
    const expected={date,metricStates:{}};
    for(const [key,cell] of days.get(date)){
      const {value,conflict,stale,error,missing,groups}=cell;
      expected[key]=conflict?null:value;
      if(conflict){
        expected.metricStates[key]='conflict';
        (expected.conflictedMetrics??=[]).push(key);
        for(const group of groups)group.conflicts++;
      }else if(value===null)expected.metricStates[key]=stale?'stale':error?'error':'missing';
      else expected.metricStates[key]=stale?'partial_stale':error||missing?'partial':'ok';
    }
    if(!sameData(row,expected))return null;
  }
  return sameData([...sources.values()],board.sources)?points:null;
}

// Observations use one row ID each, but accepted reads form a sequence, not a set.
function validReadSequence(r){
  const {trace,queriedMetrics,verification,repairRounds}=r;
  if(!Array.isArray(trace)||trace.some((e,i)=>e?.step!==i+1||typeof e.kind!=='string'||typeof e.detail!=='string')||
      trace.at(-1)?.kind!=='stop'||trace.at(-2)?.kind!=='context'||
      trace.filter(e=>e.kind==='repair').length!==repairRounds)return false;
  const results=trace.filter(e=>e.kind==='tool_result');
  const last=results.at(-1),failed='补查 '+last?.metric+' 失败';
  if(last?.detail.startsWith(failed)){
    if(!known(missingNames,last.metric)||verification?.status!=='insufficient'||
      typeof verification.reason!=='string'||!verification.reason.startsWith(failed))return false;
    results.pop();
  }
  const seen=new Map();
  return results.length===queriedMetrics.length&&queriedMetrics.every((key,i)=>{
    seen.set(key,(seen.get(key)??0)+1);
    return known(missingNames,key)&&seen.get(key)<=2&&results[i].metric===key;
  });
}

function alignedDiagnosis(r,board){
  const {run:view,causes}=board,{diagnosisCase:c,observations,queriedMetrics,ranking,evidence}=r;
  if(![causes,ranking,observations,queriedMetrics,evidence].every(Array.isArray)||
      causes.length!==subjects.length||ranking.length!==causes.length||
      view.queryCount!==queriedMetrics.length||!validReadSequence(r)||!sameData(view.queriedMetrics,queriedMetrics)||
      !natural(r.repairRounds)||view.repairRounds!==r.repairRounds||typeof r.recommendation!=='string'||
      view.recommendation!==r.recommendation||board.synthetic!==r.synthetic||board.provenance!==r.provenance)return false;
  const points=alignedObservations(r,board);
  if(!points)return false;
  const parts=budgetDetails(board);
  if(!parts)return false;
  for(const {fact,id,cost} of parts){
    const keys=fact.observationIds;
    if(!subjects.includes(fact.cause)||fact.caseId!==c.caseId||!['supports','contradicts'].includes(fact.polarity)||
        !id.startsWith('ev-'+fact.cause+'-')||!/^ev-[a-z_]+-[1-9]\d{0,3}$/.test(id)||
        !Array.isArray(keys)||!keys.length||new Set(keys).size!==keys.length||!keys.every(k=>points.has(k))||
        typeof fact.explanation!=='string'||!fact.explanation.trim())return false;
    if(cost===null)continue;
    const part=r.context.items.find(item=>item.id===id);
    if(cost===0||part.text!==fact.explanation+(part.mode==='full'?' Evidence IDs: '+keys.join(', '):''))return false;
  }
  const remaining=new Set(subjects);
  for(const [i,h] of ranking.entries()){
    if(!h||!remaining.delete(h.cause)||h.caseId!==c.caseId||!Number.isFinite(h.score)||
        i>0&&h.score>ranking[i-1].score||!Array.isArray(h.missingMetrics)||
        h.missingMetrics.some(m=>!known(missingNames,m))||!causes[i])return false;
    const {explanation,...projection}=causes[i];
    if(!sameData(h,projection))return false;
    const facts=evidence.filter(e=>e.cause===h.cause);
    const yes=facts.filter(e=>e.polarity==='supports'),no=facts.filter(e=>e.polarity==='contradicts');
    if(!sameData(h.supportEvidenceIds,yes.map(e=>e.evidenceId))||
        !sameData(h.contradictionEvidenceIds,no.map(e=>e.evidenceId)))return false;
    const expected=yes[0]?.explanation??(no.length?'反对证据：'+no[0].explanation:gapExplanation(r,h));
    if(explanation!==expected)return false;
  }
  return true;
}

export function matchesRun(id,run,version,parent=null) {
  if (!run || run.runId!==id || (version && run.inputVersion!==version) || !revisionMatches(run)) return false;
  if (parent&&!fromParent(run,parent))return false;
  if (run.status!=='completed') return ['queued','running','cancelled','failed'].includes(run.status);
  const report=run.report,scope=report?.diagnosisCase,view=run.dashboard?.run;
  if (!report||!scope||!view||report.runId!==id||!run.inputVersion||
      report.inputVersion!==run.inputVersion) return false;
  if(!sameDeclaration(report.sourceDeclaration,run.sourceDeclaration)||
      !sameDeclaration(run.dashboard.sourceDeclaration,run.sourceDeclaration))return false;
  if(run.outcome!==report.outcome||view.outcome!==report.outcome)return false;
  for(const field of ['context','contextBudgetTokens','tokenAccounting','evidence','trace']){
    if(!sameData(run.dashboard[field],report[field]))return false;
  }
  for (const key of ['storeId','caseId','skuId']) {
    if (!scope[key]||scope[key]!==run[key]||scope[key]!==view[key]) return false;
  }
  return alignedDiagnosis(report,run.dashboard)&&
    ['baselineWindow','anomalyWindow','salesSummary','verification','figures','sensitivity','weekdays','completion']
      .every(key=>sameData(view[key],(key.endsWith('Window')?scope:report)[key]));
}

const phaseLabel = { queued:'等待执行',starting:'安排任务',reading:'读取指标',repairing:'重试受影响的查询',
  ranking:'比较候选原因',verifying:'核对证据',reporting:'整理报告',
  completed:'生成报告',cancelled:'已取消',failed:'任务中断' };
const duration = value => !Number.isFinite(value) ? '—' : value<1000 ? value+' ms' : (value/1000).toFixed(1)+' 秒';
export function renderTiming(run) {
  const progress=run.progress;
  if(!progress)return '';
  const position=run.queuePosition ? '排队第 '+run.queuePosition+' 位' : phaseLabel[progress.phase];
  return [position, '等待 '+duration(run.queueMs), '执行 '+duration(run.elapsedMs),
    '读取 '+progress.reads+' 次',progress.repairs?'修复 '+progress.repairs+' 次':'',
    progress.blocked?'受限 '+progress.blocked+' 次':''].filter(Boolean).join(' · ');
}

const names={units_sold:'销量',visitors:'访客',stock_on_hand:'可售库存',paid_orders:'支付订单',
  price:'商品价格',promotion_active:'促销状态'};
const readTime=us=>!Number.isFinite(us)?'—':us>=1000?(us/1000).toFixed(2)+' ms':us+' μs';
const known=(table,key)=>typeof key==='string'&&Object.hasOwn(table,key);
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const routeLabels={index:'本地索引',scan:'逐行扫描',adapter:'数据工具'};
const stateLabels={verified:'核对通过',mismatch:'核对不符',error:'工具失败',aborted:'已中断',
  approval:'需审批 · 未执行',blocked:'已阻止 · 未执行',running:'读取中',unfinished:'结束时未返回'};
const failureHelp={
  inconsistent:'返回数据与原始快照不一致，报告已隔离。请保留原文件，先核对数据源版本和读取权限。',
  tool_deadline:'指标读取超时，未生成报告。请检查数据源，在运行状态中确认读取已退出后重试。',
  deadline:'任务已超时，请确认数据源可用后重试。',
  queue_deadline:'排队超时，任务尚未执行。请在运行状态中查看当前负载后重试。',
  shutdown:'服务关闭，任务未完成。服务重启后请重新导入数据。',
  execution:'任务未完成。请核对数据和读取状态后再试。',
};
export const taskError=run=>known(failureHelp,run?.failureCode)?failureHelp[run.failureCode]:failureHelp.execution;

// Keep dispatch order separate from return order. The first two metrics may finish
// in either order. A retry supersedes a failed attempt, never a successful row.
function acceptedReads(run){
  const {report,progress,integrity,readTrail}=run;
  if(!report||!Array.isArray(report.trace)||!Array.isArray(report.queriedMetrics)||readTrail.omitted||
      progress.phase!=='completed'||progress.repairs!==report.repairRounds||
      !natural(integrity.reordered)||integrity.reordered>integrity.verified||
      !natural(integrity.empty)||integrity.empty>integrity.verified)return null;
  const reasons=['shape','version','length','member','content'];
  if(!integrity.reasons||Object.keys(integrity.reasons).length!==reasons.length||
     !reasons.every(k=>natural(integrity.reasons[k]))||
     reasons.reduce((n,k)=>n+integrity.reasons[k],0)!==integrity.rejected)return null;
  const pending=new Map(),failed=new Set(),success=new Set();
  const uses=[],accepted=[];
  let firstRank=false,requested=null;
  for(const step of report.trace){
    if(!step||typeof step.kind!=='string'||typeof step.detail!=='string')return null;
    const {kind,metric,decision,route}=step;
    if(kind==='tool_decision'){
      const index=uses.length;
      const actual=readTrail.entries[index];
      if(!actual||pending.has(metric)||actual.metric!==metric||
         (firstRank?requested!==metric:!['units_sold','visitors'].includes(metric)))return null;
      if(decision==='execute'){
        if((route===undefined?'adapter':route?.kind)!==actual.route||
            (route!==undefined&&(!known(routeLabels,route?.kind)||!Number.isFinite(route.cost)||
              route.cost<0||route.fallback!==failed.has(metric)))||
            !['verified','error','aborted','mismatch'].includes(actual.state))return null;
        uses.push('未采用');pending.set(metric,index);
      }else{
        const expected=decision==='block'?'blocked':decision==='request_approval'?'approval':null;
        if(!expected||actual.state!==expected||route!==undefined)return null;
        uses.push('');
      }
    }else if(kind==='tool_result'){
      const index=pending.get(metric);
      if(index===undefined)return null;
      pending.delete(metric);
      if(step.detail.startsWith('补查 '+metric+' 失败')){
        if(!firstRank||report.verification?.status!=='insufficient'||!report.verification.reason?.startsWith('补查 '+metric+' 失败'))return null;
        continue;
      }
      if(readTrail.entries[index].state!=='verified'||accepted.length>=report.queriedMetrics.length||
          report.queriedMetrics[accepted.length]!==metric)return null;
      uses[index]=success.has(metric)?'复查采用':failed.has(metric)?'重试采用':'首次采用';
      accepted.push(metric);success.add(metric);failed.delete(metric);
    }else if(kind==='repair'){
      if(metric!==undefined){
        if(!pending.delete(metric))return null;
        failed.add(metric);
      }else{
        if(!pending.size||!Array.isArray(step.rerunTaskIds))return null;
        for(const key of pending.keys()){
          if(!step.rerunTaskIds.includes(key==='units_sold'?'sales':'traffic'))return null;
          failed.add(key);
        }
        pending.clear();
      }
    }else if(kind==='rank'){
      if(pending.size)return null;
      firstRank=true;requested=null;
    }else if(kind==='verify'){
      if(pending.size||!firstRank)return null;
      requested=metric??null;
    }else if(!['schedule','context','stop'].includes(kind))return null;
  }
  if(!firstRank||pending.size||accepted.length!==report.queriedMetrics.length||
      uses.length!==readTrail.entries.length)return null;
  return uses;
}

// A downloaded report has no physical access log. Only a live job detail can be checked here.
export function matchesTask(id,run,version,parent=null){
  return matchesRun(id,run,version,parent)&&(run.status!=='completed'||!!readDetails(run));
}

// Cross-check the terminal projection, not the global counters which include other requests.
export function readDetails(run){
  const {runId,inputVersion,progress:p,integrity:a,readTrail:trail,status}=run||{};
  if(typeof runId!=='string'||!runKey.test(runId)||typeof inputVersion!=='string'||!/^[a-f0-9]{64}$/.test(inputVersion)||
    !['running','failed','completed','cancelled'].includes(status)||!p||!a||!trail)return null;
  const {entries,omitted}=trail;
  if(!Array.isArray(entries)||!entries.length||entries.length>32||
    ![p.reads,p.blocked,a.checked,a.verified,a.rejected,a.recovered,a.unresolved,omitted].every(natural)||
    !natural(p.reads+p.blocked)||entries.length+omitted!==p.reads+p.blocked||(omitted&&entries.length!==32)||
    a.checked!==a.verified+a.rejected||a.checked>p.reads||a.recovered+a.unresolved>a.rejected||
    a.recovered>a.verified||(status==='completed'&&a.unresolved))return null;
  const rows=[],unresolved=new Set();
  let holds=0,rejected=0,verified=0,recovered=0;
  for(const [i,e] of entries.entries()){
    if(!e||Object.keys(e).length!==5||e.n!==i+1||!known(names,e.metric)||!known(stateLabels,e.state))return null;
    const hold=e.state==='approval'||e.state==='blocked';
    const pending=e.state==='running'||e.state==='unfinished';
    if(hold?e.route!==null:!known(routeLabels,e.route))return null;
    if(pending||hold?e.us!==null:!natural(e.us))return null;
    if(pending&&((e.state==='running')!==(status==='running')||status==='completed'))return null;
    if(hold)holds++;
    if(e.state==='mismatch'){rejected++;unresolved.add(e.metric)}
    if(e.state==='verified'){verified++;if(unresolved.delete(e.metric))recovered++}
    rows.push({n:e.n,metric:names[e.metric],route:hold?'':routeLabels[e.route],
      state:stateLabels[e.state],tone:hold||e.state==='mismatch'||e.state==='error'?'warning':'normal',
      duration:e.us===null?'':readTime(e.us)});
  }
  if(holds>p.blocked||rows.length-holds>p.reads||rejected>a.rejected||verified>a.verified||recovered>a.recovered||
    a.checked-verified-rejected>omitted-(p.blocked-holds))return null;
  if(!omitted&&(holds!==p.blocked||rejected!==a.rejected||verified!==a.verified||
    recovered!==a.recovered||unresolved.size!==a.unresolved))return null;
  if(status==='completed'&&run.report){
    const uses=acceptedReads(run);
    if(!uses)return null;
    rows.forEach((row,index)=>row.use=uses[index]);
  }
  const notes=[];
  if(omitted)notes.push('仅保留前 32 条，另有 '+omitted+' 条未展开。');
  if(a.recovered)notes.push(a.recovered+' 项已恢复。');
  if(a.unresolved)notes.push(a.unresolved+' 项尚未核对通过。'+(status==='running'?'等待处理。':'报告未发布。'));
  if(a.verified)notes.push('核对通过表示与本次输入一致，仍可能缺少业务记录。');
  if(p.reads)notes.push('按请求发起顺序排列。耗时含批次核对，并行读取的耗时不能相加。μs 表示微秒。');
  return {rows,heading:'读取明细 · '+p.reads+' 次'+(p.blocked?' · '+p.blocked+' 次未执行':''),note:notes.join('')};
}

const previousTrail=new WeakMap();
export function renderReadTrail(host,run){
  const data=readDetails(run);
  const previous=previousTrail.get(host);
  const keep=previous&&run&&previous.id===run.runId&&previous.version===run.inputVersion;
  if(!data||!keep){
    host.open=false;
    host.querySelector('#back-to-tools').hidden=true;
  }
  host.hidden=!data;
  const heading=host.querySelector('summary'),list=host.querySelector('ol'),note=host.querySelector('p');
  if(!data){
    heading.textContent='';note.textContent='';list.replaceChildren();previousTrail.delete(host);
    return;
  }
  previousTrail.set(host,{id:run.runId,version:run.inputVersion});
  heading.textContent=data.heading;
  note.textContent=data.note;
  list.replaceChildren(...data.rows.map(x=>{
    const row=document.createElement('li');
    row.dataset.tone=x.tone;
    for(const [tag,value] of [['strong',x.n+'. '+x.metric],['span',x.route],['b',x.use?x.state+' · '+x.use:x.state],['small',x.duration]]){
      const part=document.createElement(tag);part.textContent=value;row.append(part);
    }
    return row;
  }));
}

export function budgetDetails(data){
  const {context:c,contextBudgetTokens:limit,evidence}=data||{};
  if(!Array.isArray(evidence)||!Array.isArray(c?.items)||!Array.isArray(c.omittedIds)||
    !natural(c.estimatedTokens)||!natural(limit)||c.estimatedTokens>limit||
    evidence.length!==c.omittedIds.length+c.items.length)return null;
  const pending=new Map();
  for(const fact of evidence){
    if(typeof fact?.evidenceId!=='string'||!fact.evidenceId||pending.has(fact.evidenceId))return null;
    pending.set(fact.evidenceId,fact);
  }
  const rows=[];
  let used=0;
  for(const item of c.items){
    if(!pending.has(item?.id)||!['full','summary'].includes(item.mode)||!natural(item.estimatedTokens)||
      typeof item.text!=='string'||!item.text.trim())return null;
    rows.push({id:item.id,fact:pending.get(item.id),mode:item.mode==='full'?'全文':'摘要',cost:item.estimatedTokens});
    pending.delete(item.id);used+=item.estimatedTokens;
  }
  if(used!==c.estimatedTokens)return null;
  for(const id of c.omittedIds){
    if(!pending.has(id))return null;
    rows.push({id,fact:pending.get(id),mode:'未纳入',cost:null});pending.delete(id);
  }
  return rows;
}

function showAdapters(details,stats){
  const rows=details.querySelector('tbody');
  const note=details.querySelector('#operations-routes');
  rows.replaceChildren();
  note.textContent='';
  details.hidden=!stats?.calls;
  if(details.hidden)return;
  for(const [metric,label] of Object.entries(names)){
    const m=stats.metrics[metric];
    if(!m?.calls)continue;
    const row=document.createElement('tr');
    for(const value of [label,m.calls,m.rows,m.errors,m.aborted,readTime(m.duration.p50),readTime(m.duration.p95)]){
      const cell=document.createElement(row.cells.length?'td':'th');
      if(!row.cells.length)cell.scope='row';
      cell.textContent=String(value);
      row.append(cell);
    }
    rows.append(row);
  }
  const paths=stats.routes;
  const p=stats.physical;
  const inFlight=p?'在途 '+stats.active+' 次，等待退出 '+p.draining+' 次，峰值 '+p.peak+' 次。每个诊断最多并行读取 '+p.perTask+
    ' 项。工具超时 '+p.timeouts+' 次，拦截额外读取 '+p.blocked+' 次。':'';
  note.textContent=inFlight+'本地索引读取 '+paths.index+' 次，逐行扫描 '+paths.scan+' 次。'+
    '包括同步与后台导入，累计行数包含重查。统计适配器读取与批次核对耗时，每项保留最近 '+stats.window+' 次样本，μs 表示微秒。';
}

const operationNames={validate:'数据预检',submit:'提交诊断',receipt:'核对回执',progress:'查询任务',preview:'预览补查',
  revise:'提交复核',cancel:'取消任务',export:'下载报告',diagnose:'即时诊断',assistant:'报告问答',
  dataset:'读取样例',evaluation:'实验结果',other:'其他请求'};
const remedies={
  sharing:'共享回执已达上限。请打开近期任务或取消复用后单独运行。',
  retention:'重复提交保护记录已满，请保留当前页面，待释放后重试。',
  interrupted:'连接提前断开。先到近期任务确认是否已受理，再重试同一份数据。',
  version:'数据或报告版本有变化，请重新预检或打开最新报告。',
  duplicate:'该提交与已受理的任务存在冲突，请先在近期任务确认版本。',
  busy:'当前请求较多，请稍后重试。',
  gone:'记录或资源已不存在，请刷新页面核对。',
  access:'请在本机服务页面发起请求。',
  input:'请检查输入格式、文件大小及必填信息。',
  timeout:'请求超时，请先确认任务状态，必要时重试。',
  service:'服务暂不可用，恢复后请刷新状态。',
  state:'状态已经变化，请刷新查询。若实验数据未就绪，可继续使用经营诊断。',
  internal:'服务处理异常，请保留请求编号并核对当前版本。',
  integrity:'数据与预期版本不一致，已停止返回结果。请重新核对数据来源。',
};
export function requestReference(error){
  return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(error?.requestId)?' 请求编号 '+error.requestId:'';
}

function showRequests(host,http){
  const output=host.querySelector('#operations-requests');
  const info=host.querySelector('#operations-guide');
  const history=host.querySelector('#operations-issues');
  const rows=host.querySelector('tbody');
  rows.replaceChildren();
  output.textContent=info.textContent='';
  history.replaceChildren();
  host.hidden=!http?.counts;
  if(host.hidden)return;
  const counts=http.counts;
  const problems=counts.rejected+counts.failed+counts.disconnected;
  host.querySelector('summary').textContent='请求排查'+(problems?' · '+problems+' 次未正常返回':'');
  output.textContent='收到 '+counts.total+' 次 · 处理中 '+counts.active+' · 正常响应 '+counts.responded+
    ' · 请求被拒 '+counts.rejected+' · 服务异常 '+counts.failed+' · 断开 '+counts.disconnected;
  for(const {operation,counts:n,latency} of http.operations){
    const tr=document.createElement('tr');
    for(const value of [operationNames[operation]||'其他',n.total,n.rejected,n.failed,n.disconnected,
      duration(latency.p50),duration(latency.p95)]){
      const cell=document.createElement(tr.cells.length?'td':'th');
      if(!tr.cells.length)cell.scope='row';
      cell.textContent=String(value);
      tr.append(cell);
    }
    rows.append(tr);
  }
  const count=http.issues.length;
  info.textContent='HTTP 回执与任务结果分开统计。每项耗时取最近 '+http.window+
    ' 次有响应的请求。健康检查和本页刷新不计入。'+(count?'以下为最近 '+count+' 条异常记录，最多保留 '+http.issueLimit+' 条。':'暂无异常请求。');
  for(const entry of http.issues){
    const li=document.createElement('li');
    const title=document.createElement('strong');
    title.textContent=(operationNames[entry.operation]||'其他请求')+' · '+(entry.status?'HTTP '+entry.status:'连接断开')+
      ' · '+new Date(entry.at).toLocaleTimeString('zh-CN',{hour12:false})+' · '+duration(entry.elapsedMs);
    const action=document.createElement('span');
    action.textContent=remedies[entry.reason]||'请核对相应环节。';
    const code=document.createElement('code');
    code.textContent='请求编号 '+entry.id;
    li.append(title,action,code);
    history.append(li);
  }
}

function validReads(adapters,capacity,count){
  if(!adapters?.physical)return true;
  const {physical:p,active,calls,metrics,routes}=adapters;
  if(!metrics||!routes||!count(active,calls,p.perTask,p.peak,p.blocked,p.deferred,p.draining,p.timeouts,
    routes.index,routes.scan,routes.adapter)||p.perTask<1)return false;
  if(active>capacity.occupied*p.perTask||p.peak>capacity.maxConcurrent*p.perTask||
    p.draining>active||active>p.peak||p.peak>calls||p.timeouts>calls||p.deferred>calls||
    routes.index+routes.scan+routes.adapter!==calls)return false;
  let pending=0,total=0;
  for(const row of Object.values(metrics)){
    if(!row||!count(row.active,row.calls,row.succeeded,row.errors,row.aborted)||
      row.calls!==row.active+row.succeeded+row.errors+row.aborted)return false;
    pending+=row.active;
    total+=row.calls;
  }
  return pending===active&&total===calls;
}

const requestFields=['total','active','responded','rejected','failed','disconnected'];
function validDuration(row,samples){
  return !!row&&row.samples===samples&&(samples===0?row.p50===null&&row.p95===null:
    Number.isSafeInteger(row.p50)&&Number.isSafeInteger(row.p95)&&row.p50>=0&&row.p95>=row.p50);
}
function validRequests(http,count){
  const {operations,issues,counts,window,unit,issueLimit}=http;
  if(unit!=='ms'||!count(window,issueLimit)||!window||!issueLimit||!Array.isArray(operations)||!Array.isArray(issues)||
     issues.length!==Math.min(issueLimit,counts.rejected+counts.failed+counts.disconnected))return false;
  const totals=Object.fromEntries(requestFields.map(key=>[key,0]));
  const remaining=new Map();
  for(const row of operations){
    const n=row?.counts;
    if(!n||typeof row.operation!=='string'||!Object.hasOwn(operationNames,row.operation)||remaining.has(row.operation)||
       !count(...requestFields.map(key=>n[key]))||n.total!==n.active+n.responded+n.rejected+n.failed+n.disconnected||
       !validDuration(row.latency,Math.min(window,n.responded+n.failed+n.rejected)))return false;
    for(const key of requestFields)totals[key]+=n[key];
    remaining.set(row.operation,{...n});
  }
  if(!requestFields.every(key=>totals[key]===counts[key]))return false;
  const ids=new Set();
  for(const issue of issues){
    if(!issue||Object.keys(issue).length!==6||typeof issue.id!=='string'||!requestReference({requestId:issue.id})||
       ids.has(issue.id)||typeof issue.at!=='string'||!Number.isFinite(Date.parse(issue.at))||
       !count(issue.elapsedMs)||!remaining.has(issue.operation))return false;
    const code=issue.status;
    if(code!==null&&(!count(code)||code<400||code>599))return false;
    if(typeof issue.reason!=='string'||(code===null)!==(issue.reason==='interrupted')||
      !(Object.hasOwn(remedies,issue.reason)||issue.reason==='unknown'))return false;
    const type=code===null?'disconnected':code>=500?'failed':'rejected';
    if(--remaining.get(issue.operation)[type]<0)return false;
    ids.add(issue.id);
  }
  return true;
}

function validDetails(data,count){
  const {capacity:c,ingress:i,counts:n,direct:d,latency:l,adapters:a,keys:k,integrity:v,receipts:r}=data;
  if(!i||!v?.reasons||!r||!data.sharing||!a?.physical||!a.metrics||l?.unit!=='ms'||a.unit!=='us'||
      !count(c.peak,n.revisions,n.queueTimedOut,n.rejected,n.preconditionFailed,n.conflicts,k.reclaimed,k.rejected,
        d.disconnected,d.timedOut,d.shutDown,d.rejected,i.active,i.peak,i.limit,i.accepted,i.failed,i.rejected,
        r.found,r.unknown,r.gone,r.conflicts,a.window,l.window,l.queue?.samples))return false;
  if(c.maxConcurrent<1||c.maxConcurrent>c.maxRecords||c.peak<c.occupied||c.peak>c.maxConcurrent||
     !i.limit||i.active>i.peak||i.peak>i.limit||i.peak>i.accepted||i.failed+i.active>i.accepted||
     d.disconnected+d.timedOut+d.shutDown>d.failed||n.queueTimedOut>n.timedOut||n.revisions>n.accepted||
     (k.protected>0?!count(k.nextReleaseMs):k.nextReleaseMs!==null))return false;
  const samples=l.queue.samples;
  // Cancellations before admission to a worker and queue deadlines do not enter this window.
  if(!l.window||!a.window||samples>Math.min(l.window,n.completed+n.failed+n.cancelled-n.queueTimedOut)||
     samples<Math.min(l.window,n.completed)||!validDuration(l.queue,samples)||!validDuration(l.run,samples))return false;
  if(Object.keys(a.metrics).length!==Object.keys(names).length)return false;
  for(const key of Object.keys(names)){
    const m=a.metrics[key];
    if(!m||!count(m.rows)||!validDuration(m.duration,Math.min(a.window,m.calls-m.active)))return false;
  }
  const reasons=['shape','version','length','member','content'].map(key=>v.reasons[key]);
  return count(v.checked,v.rejected,v.verified,v.recovered,v.empty,v.reordered,...reasons)&&
    v.checked===v.verified+v.rejected&&v.checked<=a.calls&&v.recovered<=Math.min(v.rejected,v.verified)&&
    v.reordered+v.empty<=v.verified&&reasons.reduce((n,m)=>n+m,0)===v.rejected&&validRequests(data.http,count);
}

export function operationsAdvice(data){
  const {capacity:c,keys:k,ingress:i,adapters:a}=data;
  if(c.draining||a.physical.draining)
    return {title:'后台读取或任务仍在退出',hint:'请先在近期任务核对受理情况，等待资源释放后再试。',warn:true};
  if(i.active>=i.limit)
    return {title:'文件接收已占满',hint:'请保留已选文件，稍后重新预检。',warn:true};
  if(!k.available)
    return {title:'提交回执暂时已满',hint:'先在近期任务找回原报告，再等待回执名额释放。',warn:true};
  if(c.queued||c.occupied>=c.maxConcurrent)
    return {title:c.queued?'已有任务排队':'执行名额已占满',hint:'已提交的任务无需重发。可在近期任务查看进度。',warn:true};
  if(c.occupied)
    return {title:'诊断执行中',hint:'等待执行结束即可，可在近期任务查看进度。',warn:false};
  return {title:'当前有空余执行名额',hint:'可继续预检和诊断。',warn:false};
}

// A reduced snapshot can be used by isolated accounting tests. The panel requires every detail.
export function validOperations(data,full=false) {
  if(!data||!Number.isFinite(Date.parse(data.startedAt)))return false;
  const {capacity:c,counts:n,direct:d,keys:k,sharing:s}=data;
  const h=data.http?.counts;
  const count=(...xs)=>xs.every(v=>Number.isSafeInteger(v)&&v>=0);
  return !!(c&&n&&d&&k&&h&&
    count(n.accepted,n.completed,n.cancelled,n.failed,n.replayed,n.evictions,n.timedOut,
      c.queued,c.running,c.maxConcurrent,c.occupied,c.draining,c.retained,c.maxRecords,
      d.active,d.accepted,d.completed,d.failed,k.retained,k.protected,k.available,k.limit,
      h.total,h.active,h.responded,h.rejected,h.failed,h.disconnected)&&
    n.accepted===n.completed+n.cancelled+n.failed+c.queued+c.running&&n.timedOut<=n.failed&&
    n.accepted===n.evictions+c.retained&&c.retained<=c.maxRecords&&c.queued+c.running<=c.retained&&
    c.occupied===d.active+c.running+c.draining&&c.occupied<=c.maxConcurrent&&
    d.accepted===d.completed+d.failed+d.active&&validReads(data.adapters,c,count)&&
    k.limit===k.retained+k.protected+k.available&&
    (s===undefined?k.retained<=c.retained:
      !!s&&count(s.activeJoins,s.reportJoins,s.guardedCancels,s.retainedAliases)&&
      count(s.aliasLimit,s.refused,n.rejected,k.rejected)&&s.aliasLimit===k.limit-c.maxRecords-1&&
      s.retainedAliases<=s.aliasLimit&&s.refused+k.rejected<=n.rejected&&k.retained<k.limit&&
      k.retained>=s.retainedAliases&&s.retainedAliases<=s.activeJoins+s.reportJoins&&k.retained-s.retainedAliases<=c.retained&&
      (s.retainedAliases===0||k.retained>s.retainedAliases))&&
    h.total===h.active+h.responded+h.rejected+h.failed+h.disconnected&&(!full||validDetails(data,count)));
}

export function operationsChange(previous,current) {
  if(!previous)return '首次读取，刷新后可查看新增记录。';
  if(previous.startedAt!==current.startedAt)return '本地服务已重启，计数重新开始。旧任务可能已失效，请刷新近期任务。';
  function changes(a,b,keys){
    if(!a||!b)return keys.map(()=>0);
    return keys.map(key=>{
      // Older partial snapshots have no delta for counters they did not expose.
      // Live responses have already passed the full schema and accounting checks.
      if(a[key]===undefined||b[key]===undefined)return 0;
      const delta=b[key]-a[key];
      if(!Number.isSafeInteger(delta)||delta<0)throw Error('Operating counters regressed');
      return delta;
    });
  }
  const diff=changes(previous.counts,current.counts,['completed','failed','cancelled','replayed','accepted','rejected',
    'timedOut','evictions','queueTimedOut','conflicts','preconditionFailed','revisions']);
  const joins=changes(previous.sharing,current.sharing,['activeJoins','reportJoins','refused','guardedCancels']);
  const issues=changes(previous.http?.counts,current.http?.counts,['rejected','failed','disconnected','total','responded']);
  for(const [part,keys] of [
    ['ingress',['accepted','failed','rejected','peak']],['direct',['accepted','completed','failed','rejected']],
    ['keys',['reclaimed','rejected']],['integrity',['checked','rejected','verified','empty','recovered','reordered']],
    ['adapters',['calls']],['receipts',['found','unknown','conflicts','gone']],
  ])changes(previous[part],current[part],keys);
  const tasks=diff.slice(0,4).some(Boolean)||joins[0]||joins[1];
  const alerts=issues.slice(0,3).some(Boolean);
  if(!tasks&&!alerts)return '自上次读取以来，没有新增终态任务、重复提交或异常请求。';
  return '自上次读取以来，'+(tasks?'完成 '+diff[0]+' 项，失败 '+diff[1]+' 项，取消 '+diff[2]+' 项，同键复用 '+diff[3]+' 次。':'')+
    (joins[0]||joins[1]?'加入进行中任务 '+joins[0]+' 次，复用同版报告 '+joins[1]+' 次。':'')+
    (alerts?'请求被拒 '+issues[0]+' 次，服务异常 '+issues[1]+' 次，断开 '+issues[2]+' 次。可展开「请求排查」查看。':'');
}

export function operationsPanel(fetchJson) {
  const box=document.querySelector('#operations');
  const output=document.querySelector('#operations-stats');
  const stamp=document.querySelector('#operations-stamp');
  const details=document.querySelector('#operations-tools');
  const load=document.querySelector('#operations-load');
  const audit=document.querySelector('#operations-integrity');
  const keys=document.querySelector('#operations-keys');
  const requests=document.querySelector('#operations-http');
  const live=document.querySelector('#operations-live');
  const change=document.querySelector('#operations-change');
  const advice=document.querySelector('#operations-advice');
  const view=document.querySelector('#view-workbench');
  const visible=()=>box.open&&!view.hidden&&!document.hidden;
  let epoch=0,enabled=false,busy=false,wanted=false,timer,previous=null;
  function withdraw(){
    output.replaceChildren();
    showAdapters(details);
    showRequests(requests);
    keys.hidden=true;keys.textContent='';
    audit.hidden=true;audit.textContent='';
    advice.hidden=true;advice.replaceChildren();
    change.textContent=load.textContent=stamp.textContent='';
  }
  function plan(){
    clearTimeout(timer);
    if(!busy&&visible()&&live.checked)timer=setTimeout(refresh,5000);
  }
  function reconcile(){
    if(visible()===enabled)return;
    enabled=!enabled;epoch++;
    clearTimeout(timer);
    wanted=false;
    if(enabled)void refresh();
    else withdraw();
  }
  async function refresh() {
    if(!visible())return;
    if(!enabled){reconcile();return}
    clearTimeout(timer);
    if(busy){wanted=true;return}
    busy=true;
    box.setAttribute('aria-busy','true');
    const turn=epoch;
    if(!previous||!stamp.textContent)stamp.textContent='正在读取运行状态…';
    let inconsistent=false;
    try{
      const data=await fetchJson('/api/operations');
      if(turn!==epoch||!visible())return;
      inconsistent=true;
      if(!validOperations(data,true))throw Error('Inconsistent snapshot');
      change.textContent=operationsChange(previous,data);
      const message=operationsAdvice(data);
      const title=document.createElement('strong');
      title.textContent=message.title;
      advice.replaceChildren(title,' '+message.hint);
      advice.classList.toggle('warning',message.warn);
      advice.hidden=false;
      const {capacity:c,counts:n,latency:d}=data;
      const lines=[
        ['并发占用',c.occupied+' / '+c.maxConcurrent],
        ['正在排队',c.queued],
        ['已完成',n.completed],
        ['已取消',n.cancelled],
        ['失败',n.failed+'（超时 '+n.timedOut+'）'],
        ['重复请求复用',n.replayed],
        ['等待 P95',duration(d.queue.p95)],
        ['执行 P95',duration(d.run.p95)],
      ];
      output.replaceChildren(...lines.map(([name,value])=>{
        const group=document.createElement('div');
        const label=document.createElement('dt'),item=document.createElement('dd');
        label.textContent=name;item.textContent=value;group.append(label,item);return group;
      }));
      showAdapters(details,data.adapters);
      showRequests(requests,data.http);
      const k=data.keys;
      keys.hidden=false;
      const shared=data.sharing;
      keys.classList.toggle('warning',!k.available||shared.aliasLimit>0&&shared.retainedAliases===shared.aliasLimit);
      keys.textContent=['提交回执','已关联 '+k.retained+' 项',k.protected?'淘汰后保护 '+k.protected+' 项':'',
        '可用 '+k.available+' / '+k.limit+' 项',k.reclaimed?'已回收 '+k.reclaimed+' 项':'',
        k.rejected?'保护记录已满，拒绝 '+k.rejected+' 次':'',
        shared.retainedAliases||shared.refused?'共享回执 '+shared.retainedAliases+' / '+shared.aliasLimit+' 项':'',
        shared.refused?'共享上限拒绝 '+shared.refused+' 次':'',
        k.nextReleaseMs===null?'':'预计约 '+Math.max(1,Math.ceil(k.nextReleaseMs/1000))+' 秒后释放下一项'
      ].filter(Boolean).join(' · ');
      const check=data.integrity;
      audit.hidden=!check?.checked;
      audit.textContent=audit.hidden?'':['核对 '+check.checked+' 批','一致 '+check.verified+' 批',check.rejected?'拒绝 '+check.rejected+' 批':'',
        check.recovered?'重新核对通过 '+check.recovered+' 次':'',check.empty?'原表无对应记录 '+check.empty+' 批':'',
        check.reordered?'已恢复原表顺序 '+check.reordered+' 批':''].filter(Boolean).join(' · ');
      const direct=data.direct;
      const ingress=data.ingress;
      const limits=direct&&ingress?[
        data.sharing?.activeJoins?'加入在途诊断 '+data.sharing.activeJoins+' 次':'',
        data.sharing?.reportJoins?'复用同版报告 '+data.sharing.reportJoins+' 次':'',
        data.sharing?.guardedCancels?'共享取消提醒 '+data.sharing.guardedCancels+' 次':'',
        data.receipts?.found?'核对找回 '+data.receipts.found+' 次':'',
        n.revisions?'复核提交 '+n.revisions+' 次':'',
        n.rejected?'后台拒绝 '+n.rejected+' 次':'',direct.active?'同步执行中 '+direct.active+' 个':'',
        direct.rejected?'同步拒绝 '+direct.rejected+' 次':'',
        ingress.active?'正在接收 '+ingress.active+' / '+ingress.limit+' 份':'',ingress.rejected?'接收拒绝 '+ingress.rejected+' 次':'',
        n.conflicts+n.preconditionFailed?'版本或键冲突 '+(n.conflicts+n.preconditionFailed)+' 次':'',
        n.queueTimedOut?'排队超时 '+n.queueTimedOut+' 次':'',
      ]:[];
      load.classList.toggle('warning',!!c.draining);
      load.textContent=(c.draining?c.draining+' 个已结束的诊断仍在等待后台退出，暂时占用执行名额。':'')+limits.filter(Boolean).join(' · ');
      load.hidden=!load.textContent;
      stamp.textContent='更新于 '+new Date().toLocaleTimeString('zh-CN')+' · 计数自本次启动起累计。耗时统计最近 '+
        d.run.samples+' 个已执行的终态任务，P95 表示其中约 95% 的耗时不超过该值。';
      previous=data;
    }catch{
      if(turn!==epoch||!visible())return;
      withdraw();
      stamp.textContent=inconsistent?'运行统计不一致，已隐藏该次数据。请重新刷新。':'暂时无法读取运行状态，请检查本地服务后刷新。';
    }finally{
      busy=false;
      box.setAttribute('aria-busy','false');
      if(wanted&&visible()){wanted=false;void refresh()}
      else plan();
    }
  }
  box.addEventListener('toggle',reconcile);
  document.addEventListener('visibilitychange',reconcile);
  new MutationObserver(reconcile).observe(view,{attributes:true,attributeFilter:['hidden']});
  live.addEventListener('change',()=>{
    stamp.setAttribute('aria-live',live.checked?'off':'polite');
    plan();
  });
  document.querySelector('#operations-refresh').addEventListener('click',refresh);
  return refresh;
}

const pairNames={traffic_decline:'访客流量下降',conversion_decline:'支付转化下降',
  stockout:'缺货',price_or_promotion_change:'价格或促销变化'};
const requiredMetrics={traffic_decline:['visitors'],stockout:['stock_on_hand'],
  conversion_decline:['visitors','paid_orders'],price_or_promotion_change:['price','promotion_active']};

// The comparison preview reflects only evidence already admitted to the published context.
export function pairTopics(board){
  const view=board?.run,rows=budgetDetails(board);
  if(!rows||!view?.verification||view.verification.screening||!Array.isArray(view.queriedMetrics))return [];
  return Object.entries(pairNames).map(([cause,name])=>{
    const matching=rows.filter(x=>x.fact.cause===cause);
    const yes=[],no=[];
    for(const {id,fact,cost} of matching){
      if(cost!==null)(fact.polarity==='supports'?yes:no).push(id);
    }
    const omitted=matching.length-yes.length-no.length;
    const pending=requiredMetrics[cause].filter(metric=>!view.queriedMetrics.includes(metric));
    const missing=board.causes?.find(h=>h.cause===cause)?.missingMetrics??[];
    const gaps=requiredMetrics[cause].filter(metric=>!pending.includes(metric)&&missing.includes(metric));
    const details=[];
    if(yes.length+no.length)details.push('支持 '+yes.length+' 条，反证 '+no.length+' 条');
    if(omitted)details.push(omitted+' 条未纳入问答');
    if(pending.length)details.push('未查询'+pending.map(m=>names[m]).join('、'));
    if(gaps.length)details.push(gaps.map(m=>names[m]).join('、')+'数据不足');
    return {cause,name,yes,no,hint:details.join('。')||'已查数据不足以形成可引用证据'};
  });
}
export function comparisonMessage(picked){
  if(picked?.length!==2||new Set(picked.map(x=>x?.cause)).size!==2||
      picked.some(x=>!known(pairNames,x?.cause)))throw Error('请选择两个不同方向。');
  const names=picked.map(x=>pairNames[x.cause]).join('和');
  const visible=picked.filter(x=>x.yes?.length||x.no?.length).length;
  if(!visible)return names+'各有哪些证据缺口？';
  return '比较'+names+(visible===1?'，请指出可引用的正反证据和缺口。':'，请一并列出正反证据。');
}
export function alignedPair(picked,reply){
  if(reply?.topic!==undefined||reply?.continued!==undefined||!Array.isArray(reply?.referenceIds))return false;
  // A two-topic request uses at most four references, one for each visible direction and polarity.
  const groups=picked.flatMap(x=>[x.yes,x.no]).filter(ids=>ids.length);
  const refs=reply.referenceIds;
  return refs.length===groups.length&&new Set(refs).size===refs.length&&
    groups.every(group=>refs.filter(id=>group.includes(id)).length===1);
}

export function makePairPicker(dialog,unavailable,ask){
  const form=dialog.querySelector('form'),options=dialog.querySelector('#pair-options');
  const status=dialog.querySelector('#pair-count'),submit=dialog.querySelector('#pair-send');
  const help=dialog.querySelector('#pair-help'),standard=help.textContent;
  const hasReference=item=>item.yes.length+item.no.length>0;
  // Bind generated messages to their original scope. A retry from the text box is checked too.
  const messages=new Map();
  let session=null;
  function dismiss(){
    if(dialog.open)dialog.close();
    options.replaceChildren();status.textContent='';submit.disabled=true;
  }
  function reset(){
    dismiss();messages.clear();session=null;
  }
  function selected(){
    return session?.topics.filter((_,i)=>options.children[i]?.querySelector('input').checked)??[];
  }
  function update(){
    const checked=selected(),count=checked.length,available=checked.filter(hasReference);
    const visibility=available.length===2?'两项均有引用':available.length?'仅'+available[0].name+'有引用':'两项均无引用';
    submit.textContent=count===2&&!available.length?'询问证据缺口':'发送对照问题';
    for(const item of options.querySelectorAll('input'))item.disabled=!item.checked&&count>=2;
    submit.disabled=count!==2||unavailable();
    status.textContent='已选 '+count+' / 2 项'+(count===2?' · '+visibility+'。取消一项可更换。':'');
  }
  function show(owner){
    if(session!==owner||unavailable()||dialog.open)return;
    help.textContent=owner.visible?standard:'当前问答没有可引用的原因证据。可查看两项还缺什么，不会自动补查。';
    const rows=owner.topics.map(({name,cause,hint})=>{
      const row=document.createElement('label');
      const input=document.createElement('input');
      input.type='checkbox';input.value=cause;
      const info=document.createElement('span'),title=document.createElement('strong'),detail=document.createElement('small');
      title.textContent=name;detail.textContent=hint;
      info.append(title,detail);row.append(input,info);
      return row;
    });
    options.replaceChildren(...rows);
    update();dialog.showModal();
  }
  function attach(host,board){
    const topics=pairTopics(board);
    if(!topics.length)return;
    const owner={topics,visible:topics.some(hasReference)};session=owner;
    for(const a of topics)for(const b of topics)if(a!==b){
      const pair=[a,b];
      messages.set(comparisonMessage(pair),pair);
    }
    const direct=board.causes.map(h=>topics.find(x=>x.cause===h.cause))
      .filter(x=>x&&(x.yes.length||x.no.length)).slice(0,2);
    if(direct.length===2){
      const short={stockout:'缺货',traffic_decline:'流量',conversion_decline:'转化',price_or_promotion_change:'价格或促销'};
      const compare=document.createElement('button');
      compare.type='button';compare.id='assistant-compare';
      compare.textContent='对照'+direct.map(x=>short[x.cause]).join('与');
      compare.dataset.question=comparisonMessage(direct);
      host.append(compare);
    }
    const open=document.createElement('button');
    open.type='button';open.id='assistant-pick';open.textContent=owner.visible?'自选两项对照':'查看两项证据缺口';
    open.setAttribute('aria-haspopup','dialog');open.setAttribute('aria-controls',dialog.id);
    open.addEventListener('click',()=>show(owner));host.append(open);
  }
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const pair=selected();
    if(unavailable()||!dialog.open||pair.length!==2)return;
    const message=comparisonMessage(pair);
    dismiss();
    void ask(message);
  });
  dialog.querySelector('#pair-cancel').addEventListener('click',dismiss);
  dialog.addEventListener('close',()=>{if(!dialog.open)dismiss()});
  options.addEventListener('change',update);
  return {attach,dismiss,reset,match:message=>messages.get(message)};
}
