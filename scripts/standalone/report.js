import {rankCauses} from '../../src/algorithms/ranking.ts';
import {summarizeSales,verifyConclusion} from '../../src/algorithms/verification.ts';
import {selectReportContext,reportChunks} from '../../src/algorithms/report-budget.ts';
import {recommendation} from '../../src/agent/diagnose.ts';
import {METRIC_UNITS} from '../../src/domain/contracts.ts';
import {readTopic,replyForReport} from '../../src/runtime/continuation.ts';
import {publicMatch} from '../../src/runtime/public-versions.ts';
import {parseDocument,inspectInput,verifiedInput,derived} from './engine.js';

const number=n=>Number.isSafeInteger(n)&&n>=0;
const metric=k=>typeof k==='string'&&Object.hasOwn(METRIC_UNITS,k);
const version=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=v=>typeof v==='string'&&/^run-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);
const wire=v=>JSON.parse(JSON.stringify(v));
const invalid=()=>Error('报告不完整、版本不支持或与逐日记录不一致。请重新下载当前版本的完整单品报告。');
function need(v){if(!v)throw invalid()}
function equivalent(a,b){
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&equivalent(a[k],b[k]));
}
function fields(data,required,optional=''){
  need(data&&typeof data==='object'&&!Array.isArray(data));
  const keys=required.split(' '),allowed=new Set([...keys,...(optional?optional.split(' '):[])]);
  need(keys.every(k=>Object.hasOwn(data,k))&&Object.keys(data).every(k=>allowed.has(k)));
}
function base(r){
  const {diagnosisCase,observations,sourceDeclaration:d}=r;
  return {diagnosisCase,observations,...d.synthetic!==null&&{synthetic:d.synthetic},
    ...d.provenance!==null&&{provenance:d.provenance}};
}

function contextCheck(r){
  const {context:c,contextBudgetTokens:limit,tokenAccounting:account}=r;
  fields(c,'items omittedIds estimatedTokens');
  need(number(limit)&&limit<=1024&&number(c.estimatedTokens)&&c.estimatedTokens<=limit);
  need(Array.isArray(c.items)&&Array.isArray(c.omittedIds)&&c.items.length+c.omittedIds.length===r.evidence.length);
  if(account==='heuristic'){
    need(equivalent(c,selectReportContext(r.evidence,{lead:r.ranking[0]?.cause,later:r.verification.laterCause},limit)));
    return;
  }
  // A saved external tokenizer is not available in the file. Check the exact
  // retained and omitted set, wire text, and arithmetic. Never count anew here.
  need(account==='provided-counter'&&!r.localEdition);
  const chunks=new Map(reportChunks(r.evidence).map(e=>[e.id,e]));
  let total=0;
  for(const item of c.items){
    fields(item,'id category mode text estimatedTokens');
    const e=chunks.get(item.id);
    need(e&&chunks.delete(item.id)&&item.category===e.category&&['full','summary'].includes(item.mode));
    need(item.text===(item.mode==='full'?e.fullText:e.summaryText));
    need(number(item.estimatedTokens)&&item.estimatedTokens>0);
    total+=item.estimatedTokens;
  }
  for(const key of c.omittedIds)need(chunks.delete(key));
  need(!chunks.size&&total===c.estimatedTokens);
}
const kinds=new Set(['schedule','repair','tool_decision','tool_result','rank','verify','context','stop']);
function events(r){
  const a=r.trace,done=[],outstanding=new Map();
  need(Array.isArray(a)&&a.length>=5&&a.length<=512);
  need(a[0].kind==='schedule'&&a.at(-2).kind==='context'&&a.at(-1).kind==='stop');
  need(a.some(e=>e.kind==='rank')&&a.some(e=>e.kind==='verify'));
  let repairs=0;
  for(const [i,e] of a.entries()){
    need(e?.step===i+1&&kinds.has(e.kind)&&typeof e.detail==='string');
    need(e.metric===undefined||metric(e.metric));
    if(e.kind==='repair')repairs++;
    if(e.kind==='context'||e.kind==='stop')need(i>=a.length-2);
    const k=e.metric;
    if(e.kind==='tool_decision'){
      need(metric(k)&&['execute','block','request_approval'].includes(e.decision));
      if(e.decision==='execute')outstanding.set(k,1+(outstanding.get(k)??0));
    }
    if(e.kind==='tool_result'){
      need(metric(k)&&outstanding.get(k)>0);
      outstanding.set(k,outstanding.get(k)-1);done.push(k);
    }
  }
  need(number(r.repairRounds)&&repairs===r.repairRounds);
  need(equivalent(done,r.queriedMetrics)&&[...outstanding.values()].reduce((a,b)=>a+b,0)<=repairs);
  const {items,omittedIds,estimatedTokens}=r.context;
  const n=items.filter(x=>x.mode==='summary').length;
  const text=r.tokenAccounting==='heuristic'?'预计使用':'逐条正文计数';
  need(a.at(-2).detail==='问答保留 '+(items.length-n)+' 份全文、'+n+' 份摘要，省略 '+omittedIds.length+
    ' 项。'+text+' '+estimatedTokens+'/'+r.contextBudgetTokens+' Token。');
  need(a.at(-1).detail==='诊断结束，共完成 '+done.length+' 次指标查询');
}

function revision(r){
  const h=r.revision;
  fields(h,'parentRunId parentVersion sequence previous changes');
  need(id(h.parentRunId)&&h.parentRunId!==r.runId&&version(h.parentVersion)&&h.parentVersion!==r.inputVersion);
  need(number(h.sequence)&&h.sequence>0&&Array.isArray(h.changes)&&h.changes.length>0&&h.changes.length<=60);
  fields(h.previous,'outcome changeRatio cause missing');
  const seen=new Set();
  for(const row of h.changes){
    fields(row,'metric observedDate window priority reason');
    const w=row.window==='baseline'?r.diagnosisCase.baselineWindow:row.window==='anomaly'?r.diagnosisCase.anomalyWindow:null;
    const key=row.metric+'/'+row.observedDate;
    need(!seen.has(key)&&metric(row.metric)&&w&&typeof row.observedDate==='string'&&
      /^\d{4}-\d\d-\d\d$/.test(row.observedDate)&&row.observedDate>=w.start&&row.observedDate<=w.end&&
      new Date(row.observedDate).toISOString().startsWith(row.observedDate));
    need(['absent','missing','error','stale'].includes(row.reason)&&['onset','sales','detail'].includes(row.priority));
    seen.add(key);
  }
}

function audit(r){
  fields(r,'provenance synthetic diagnosisCase observations evidence ranking verification salesSummary queriedMetrics trace '+
    'context contextBudgetTokens tokenAccounting recommendation repairRounds inputVersion sourceDeclaration outcome '+
    'figures sensitivity weekdays completion runId','revision localEdition');
  need(id(r.runId)&&version(r.inputVersion));
  need(r.localEdition===undefined||r.localEdition==='single-file-v1');
  need([true,false,null].includes(r.synthetic)&&r.sourceDeclaration?.synthetic===r.synthetic);
  const declared=r.sourceDeclaration.provenance;
  need(declared===null||typeof declared==='string'&&declared.trim());
  need((declared??'unverified-user-json')===r.provenance);
  need(equivalent(r.sourceDeclaration,{synthetic:r.synthetic,provenance:declared,authenticated:false,...publicMatch(r.inputVersion)}));
  const data=verifiedInput(base(r));
  const metrics=r.queriedMetrics;
  need(Array.isArray(metrics)&&metrics.length>0&&metrics.length<=12&&metrics.every(metric));
  need(data.observations.every(x=>metrics.includes(x.metric)));
  const {evidence,ranking}=rankCauses(data.diagnosisCase,data.observations);
  const summary=summarizeSales(data.diagnosisCase,data.observations);
  need(equivalent(wire({evidence,ranking,summary}),{evidence:r.evidence,ranking:r.ranking,summary:r.salesSummary}));
  const v=verifyConclusion(data.diagnosisCase,data.observations,evidence,ranking,metrics);
  if(v.status==='needs_data'){
    // Limit reached is a conservative stop, never a supported diagnosis.
    const final={caseId:v.caseId,status:'insufficient',salesGap:v.salesGap,
      reason:v.reason+'。达到最多 4 次补查或无可继续查询的指标。'};
    need(metrics.length>=6&&equivalent(wire(final),r.verification));
  }else need(equivalent(wire(v),r.verification));
  need(r.recommendation===recommendation(r.verification,ranking));
  contextCheck(r);events(r);
  const view=wire(derived(r));
  for(const [key,value] of Object.entries(view))need(equivalent(value,r[key]));
  if(r.revision!==undefined)revision(r);
  return r;
}

export function reopen(text){
  const r=parseDocument(text,16);
  if(!r?.verification&&r?.diagnosisCase&&r?.observations)throw Error('这是原始输入，请选择导入日报来预检。');
  try{return audit(r)}catch{throw invalid()}
}

export function ask(r,message,topic){
  if(typeof message!=='string'||!message.trim()||message.length>2000)throw Error('请填写 1 至 2000 个字符的问题。');
  const q=message.trim();
  const current=readTopic(r.runId,topic);
  // The original file alone cannot verify a parent or facts held by a different report.
  if(r.revision&&/补查后|补充后|上版|上(?:一)?次|两版|复核(?:前后|后|结果)|revision|previous report/i.test(q.normalize('NFKC'))){
    return {mode:'local-report',answer:'文件标记为补查报告。单份文件无法核对上版结论，请同时查看上次保存的原报告。',
      referenceIds:[],suggestions:['本次的证据有哪些？','反对证据有哪些？']};
  }
  const result=replyForReport({...r,revision:undefined},q,current);
  const available=new Set(r.context.items.map(x=>x.id));
  need(result.referenceIds.every(k=>available.has(k)));
  return result;
}

export async function matchOriginal(r,text){
  const {input,inputVersion}=await inspectInput(text);
  const d=base(r),queries=new Set(r.queriedMetrics);
  const rows=input.observations.filter(x=>queries.has(x.metric));
  const seen=new Map(rows.map(x=>[x.observationId,x]));
  if(r.inputVersion!==inputVersion||!equivalent(d.diagnosisCase,input.diagnosisCase)||
    d.synthetic!==input.synthetic||d.provenance!==input.provenance||seen.size!==d.observations.length||
    d.observations.some(x=>!equivalent(x,seen.get(x.observationId))))
    throw Error('原件版本、范围或已读记录与报告不符。请重新选择当时导出的输入 JSON。');
  return true;
}
