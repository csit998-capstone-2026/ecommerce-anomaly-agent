import {fileText} from '../../src/runtime/input-format.ts';
import {dailyProjection,describeFigure} from '../../src/runtime/measurements.ts';
import {predatesObservedDay} from '../../src/algorithms/daily-observations.ts';
import {inspectInput,sheetScopes,sheetPreview,prepareSheet,runDiagnosis} from './engine.js';
import {reopen,ask,matchOriginal} from './report.js';

const wrong=()=>Error('当前选择已变化，请重新打开文件并核对商品。');
async function fromFile(file,limit=1){
  if(!Number.isSafeInteger(file?.size)||file.size<=0||file.size>limit*1048576)
    throw Error('请选择非空且不超过 '+limit+' MiB 的文件。');
  try{return await fileText(file)}catch{throw Error('文件读取失败，请确认仍可读取并使用 UTF-8 编码。')}
}

function outline(r,historical,duration){
  const {runId,inputVersion,diagnosisCase:d,synthetic,outcome,salesSummary:s,verification:v}=r;
  const {items,estimatedTokens,omittedIds}=r.context;
  const available=new Set(items.map(x=>x.id));
  const lead=outcome==='investigate'?(v.initialCause??r.ranking[0].cause):null;
  const evidence=v.screening?[]:r.evidence.filter(x=>available.has(x.evidenceId)).map(x=>({
    id:x.evidenceId,cause:x.cause,against:x.polarity==='contradicts',text:x.explanation,
    date:x.eventDay,count:x.observationIds.length,drop:x.salesDropDay
  }));
  const reads=r.queriedMetrics;
  const quality=Object.entries(r.figures).map(([metric,x])=>({metric,state:x.state,description:describeFigure(r.figures,metric)}));
  const daily=dailyProjection(r.observations).series.map(row=>({
    date:row.date,sales:row.units_sold??null,stock:row.stock_on_hand??null,people:row.visitors??null,
    salesState:row.metricStates.units_sold,stockState:row.metricStates.stock_on_hand,peopleState:row.metricStates.visitors
  }));
  const stages=r.trace.map(t=>({kind:t.kind,metric:t.metric,decision:t.decision}));
  return {phase:historical?'archive':'diagnosed',runId,inputVersion,scope:d,synthetic,outcome,lead,later:v.laterCause??null,
    catalog:r.sourceDeclaration.catalogMatch??null,revision:!!r.revision,fromOffline:!!r.localEdition,
    summary:s,reason:v.reason,action:r.recommendation,evidence,quality,daily,reads,
    stages,repairs:r.repairRounds,duration,accounting:r.tokenAccounting,estimatedTokens,limit:r.contextBudgetTokens,
    full:items.filter(x=>x.mode==='full').length,kept:items.length,omitted:omittedIds.length,
    sensitivity:r.sensitivity,stock:r.figures.stock,coverage:r.observations.length,
    ranks:r.ranking.map(x=>({cause:x.cause,score:x.score,pros:x.supportEvidenceIds.length,cons:x.contradictionEvidenceIds.length}))
  };
}

function listRows(r,id){
  if(r.verification.screening||!r.context.items.some(x=>x.id===id))throw wrong();
  const e=r.evidence.find(x=>x.evidenceId===id);
  if(!e)throw wrong();
  const keys=new Set(e.observationIds);
  const rows=r.observations.flatMap((x,i)=>keys.has(x.observationId)?[{
    row:i+1,date:x.observedDate,metric:x.metric,value:x.value,state:x.status,stale:predatesObservedDay(x),
    source:x.source,updated:x.sourceUpdatedAt
  }]:[]);
  if(rows.length!==keys.size)throw wrong();
  return rows.sort((a,b)=>a.date.localeCompare(b.date)||a.row-b.row);
}

// One source per worker. Re-use is bounded by this worker's lifetime and
// requires the original confirmed input version. No code here touches HTTP.
export function createSession(progress=()=>{},diagnose=runDiagnosis){
  const controller=new AbortController(),signal=controller.signal;
  let loaded=false,editing=false,packet,raw,groups,selected,job,report,view;
  const active=()=>signal.throwIfAborted();
  function commit(data){
    active();packet=data;
    return {phase:'preview',summary:data.summary,inputVersion:data.inputVersion,synthetic:data.input.synthetic??null};
  }
  async function load(m){
    if(loaded)throw wrong();
    loaded=true;
    const text=await fromFile(m.file,m.type==='open'?16:1);
    active();
    if(m.type==='open'){
      report=reopen(text);
      view=outline(report,true,null);return view;
    }
    if(m.type==='input')return commit(await inspectInput(text));
    groups=sheetScopes(text);raw=text;
    if(!groups.length)throw Error('未找到含成交件数的日报行。');
    return {phase:'csv',scopes:groups};
  }
  async function run(){
    const start=performance.now();
    const result=await diagnose(packet,packet.inputVersion,signal,({kind,metric,step})=>{
      active();progress({kind,metric,step});
    });
    active();
    // Re-open the exact wire representation now, before it is displayed or saved.
    const checked=reopen(JSON.stringify(result));
    view=outline(checked,false,Math.max(0,Math.round(performance.now()-start)));
    report=checked;raw=null;groups=null;
    return view;
  }
  async function perform(m){
    active();
    if(editing)throw wrong();
    if(m.type==='start'){
      if(!packet||packet.inputVersion!==m.inputVersion)throw wrong();
      if(!job)job=run();
      return job;
    }
    if(['input','csv','open','choose','preview'].includes(m.type)){
      if(job||report)throw wrong();
      editing=true;
      try{
        if(['input','csv','open'].includes(m.type))return await load(m);
        packet=null;
        if(!groups||!Number.isInteger(m.index)||!groups[m.index])throw wrong();
        if(m.type==='choose'){
          selected=null;
          const details=sheetPreview(raw,groups[m.index]);
          selected=m.index;return details;
        }
        if(selected!==m.index)throw wrong();
        return commit(await prepareSheet(raw,{...m.options,scope:groups[m.index]}));
      }finally{editing=false}
    }
    if(!report||m.runId!==report.runId||m.inputVersion!==report.inputVersion)throw wrong();
    if(m.type==='match'){
      const text=await fromFile(m.file);active();
      const matches=await matchOriginal(report,text);active();return matches;
    }
    if(m.type==='export'&&packet&&view.phase==='diagnosed'&&['report','input'].includes(m.which))
      return JSON.stringify(m.which==='input'?packet.input:report);
    if(m.type==='evidence')return listRows(report,m.key);
    if(m.type==='question')return ask(report,m.text,m.topic);
    throw wrong();
  }
  return {
    async perform(m){const result=await perform(m);active();return structuredClone(result)},
    close(){controller.abort();packet=null;raw=null;groups=null;report=null;view=null;job=null}
  };
}
