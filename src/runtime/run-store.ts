import { operatorFigures, type OperatorFigures } from './measurements.ts';
import { isDeepStrictEqual } from 'node:util';
import { summarizeSales } from '../algorithms/verification.ts';
import { randomUUID } from 'node:crypto';
import { diagnoseWithTools, type AgentTraceEvent, type DiagnosisReport } from '../agent/diagnose.ts';
import type { BusinessDataset } from '../data/json-tools.ts';
import { createSnapshotReadTools } from '../data/snapshot-tools.ts';
import type { buildDashboard } from '../server.ts';
import { HttpRequestError, submissionKey, versionOf } from './requests.ts';
import { businessOutcome,type BusinessOutcome } from './business-state.ts';

export interface RunStoreOptions {
  maxRecords?: number;
  maxConcurrent?: number;
  runTimeoutMs?: number;
  keyRetentionMs?: number;
  maxKeys?: number;
  diagnose?: typeof diagnoseWithTools;
  contextTokenCounter?: (text: string) => number;
}

export function declarationOf(dataset: BusinessDataset) {
  return { synthetic:dataset.synthetic ?? null, provenance:dataset.provenance ?? null, authenticated:false as const };
}

type RunStatus = 'queued'|'running'|'completed'|'failed'|'cancelled';
type Phase = 'queued'|'starting'|'reading'|'repairing'|'ranking'|'verifying'|'reporting'|'completed'|'failed'|'cancelled';
type FailureCode = 'deadline'|'inconsistent'|'execution'|'shutdown';
type Binding = { runId:string; version:string; expiresAt:number };
interface RunRecord {
  runId:string;
  caseId:string;
  storeId:string;
  skuId:string;
  inputVersion:string;
  status:RunStatus;
  createdAt:string;
  startedAt:string|null;
  finishedAt:string|null;
  created:number;
  started?:number;
  finished?:number;
  dataset?:BusinessDataset;
  sourceDeclaration:ReturnType<typeof declarationOf>;
  progress:{phase:Phase; reads:number; repairs:number; blocked:number};
  report?:DiagnosisReport & { sourceDeclaration:ReturnType<typeof declarationOf>; runId:string; inputVersion:string; outcome:BusinessOutcome; figures:OperatorFigures };
  dashboard?:ReturnType<typeof buildDashboard> & {sourceDeclaration:ReturnType<typeof declarationOf>};
  error?:string;
  failureCode?:FailureCode;
  binding?:Binding;
  controller?:AbortController;
  timer?:ReturnType<typeof setTimeout>;
}

const retention = {ephemeral:true,retention:'memory-only; lost on server restart'};
const failureMessages:Record<FailureCode,string> = {
  deadline:'任务超时，已停止等待。请检查数据源后重新诊断。',
  execution:'诊断任务失败，请检查数据或稍后重试。',
  shutdown:'服务已关闭，任务未执行。',
  inconsistent:'报告与提交的数据范围不一致，结果已隔离。请重新提交正确的数据。'
};
const round = (ms:number) => Math.max(0, Math.round(ms));
const latency = (values:number[]) => {
  const sorted=values.toSorted((a,b)=>a-b);
  const at=(p:number)=>sorted[Math.ceil(p*sorted.length)-1] ?? null;
  return { samples:sorted.length,p50:at(.5),p95:at(.95) };
};
const phaseFor: Record<AgentTraceEvent['kind'],Phase> = {
  schedule:'starting',repair:'repairing',tool_decision:'reading',tool_result:'reading',
  rank:'ranking',verify:'verifying',context:'reporting',stop:'reporting',
};

// Job runner output must be a projection of the captured, read-only input.
// No independently reconstructed sales totals or untraceable citations are published.
function sameSnapshot(dataset:BusinessDataset,report:DiagnosisReport): boolean {
  const input=dataset.diagnosisCase;
  const queried=new Set(report.queriedMetrics);
  const source=new Map(dataset.observations.filter(o=>queried.has(o.metric)).map(o=>[o.observationId,o]));
  if(source.size!==report.observations.length)return false;
  const ids=new Set<string>();
  for(const row of report.observations){
    if(ids.has(row.observationId)||!isDeepStrictEqual(source.get(row.observationId),row))return false;
    ids.add(row.observationId);
  }
  const evidenceIds=new Set(report.evidence.map(e=>e.evidenceId));
  if(evidenceIds.size!==report.evidence.length||
    report.evidence.some(e=>e.caseId!==input.caseId||e.observationIds.some(id=>!ids.has(id)))||
    report.ranking.some(h=>h.caseId!==input.caseId||
      [...h.supportEvidenceIds,...h.contradictionEvidenceIds].some(id=>!evidenceIds.has(id))))return false;
  if(!isDeepStrictEqual(summarizeSales(input,report.observations),report.salesSummary))return false;
  const c=report.diagnosisCase;
  return c.caseId===input.caseId && c.skuId===input.skuId && c.storeId===input.storeId &&
    c.schemaVersion===input.schemaVersion && report.verification.caseId===input.caseId &&
    c.baselineWindow.start===input.baselineWindow.start && c.baselineWindow.end===input.baselineWindow.end &&
    c.anomalyWindow.start===input.anomalyWindow.start && c.anomalyWindow.end===input.anomalyWindow.end &&
    report.observations.every(r=>r.caseId===input.caseId && r.storeId===input.storeId && r.skuId===input.skuId);
}

export function createRunStore(dashboard:typeof buildDashboard,options:RunStoreOptions={}) {
  const maxRecords=options.maxRecords??20;
  const maxConcurrent=options.maxConcurrent??Math.min(2,maxRecords);
  const runTimeoutMs=options.runTimeoutMs??120_000;
  const keyRetentionMs=options.keyRetentionMs??600_000;
  const maxKeys=options.maxKeys??4096;
  if(!Number.isInteger(maxRecords)||maxRecords<1||maxRecords>100||
      !Number.isInteger(maxConcurrent)||maxConcurrent<1||maxConcurrent>maxRecords||
      !Number.isInteger(maxKeys)||maxKeys<=maxRecords||maxKeys>100_000||
      !Number.isInteger(runTimeoutMs)||runTimeoutMs<1||runTimeoutMs>3_600_000||
      !Number.isInteger(keyRetentionMs)||keyRetentionMs<1||keyRetentionMs>86_400_000) {
    throw new Error('Invalid run store capacity or deadline');
  }
  const diagnose=options.diagnose??diagnoseWithTools;
  const records=new Map<string,RunRecord>();
  const bindings=new Map<string,Binding>();
  const startedAt=new Date().toISOString();
  const times:{queue:number;run:number}[]=[];
  const counts={accepted:0,completed:0,cancelled:0,failed:0,timedOut:0,replayed:0,
    conflicts:0,expiredKeys:0,evictions:0,rejected:0,preconditionFailed:0,reads:0,repairs:0,blocked:0};
  let occupied=0,peak=0,scheduled=false,stopped=false;
  const queued=()=>[...records.values()].filter(r=>r.status==='queued');

  function summarize(r:RunRecord) {
    const now=performance.now();
    return {
      runId:r.runId,status:r.status,createdAt:r.createdAt,startedAt:r.startedAt,finishedAt:r.finishedAt,
      caseId:r.caseId,storeId:r.storeId,skuId:r.skuId,sourceDeclaration:r.sourceDeclaration,
      progress:{...r.progress},inputVersion:r.inputVersion,
      queuePosition:r.status==='queued'?queued().indexOf(r)+1:null,
      queueMs:round((r.started??r.finished??now)-r.created),
      elapsedMs:r.started===undefined?null:round((r.finished??now)-r.started),
      ...(r.failureCode?{failureCode:r.failureCode}:{}),
      ...(r.status==='completed'&&r.report?{outcome:r.report.outcome}:{}),
    };
  }

  function finish(r:RunRecord,status:'completed'|'failed'|'cancelled',code?:FailureCode) {
    if(r.finished!==undefined) return;
    const now=performance.now();
    r.finished=now;
    r.finishedAt=new Date().toISOString();
    r.status=status;
    r.progress.phase=status;
    counts[status]++;
    if(r.timer) clearTimeout(r.timer);
    if(r.binding) r.binding.expiresAt=now+keyRetentionMs;
    if(code) {r.failureCode=code;r.error=failureMessages[code];}
    if(code==='deadline') counts.timedOut++;
    if(r.started!==undefined){
      times.push({queue:round(r.started-r.created),run:round(now-r.started)});
      if(times.length>200)times.shift();
    }
    r.dataset=undefined;
    // Seal the transition before the adapter's abort callback can run.
    if(status==='cancelled'||code==='deadline') r.controller?.abort();
  }

  async function execute(r:RunRecord) {
    const dataset=r.dataset!;

    r.status='running';
    r.started=performance.now();
    r.startedAt=new Date().toISOString();
    r.controller=new AbortController();
    r.progress.phase='starting';
    r.timer=setTimeout(()=>finish(r,'failed','deadline'),runTimeoutMs);
    const onTrace=(event:AgentTraceEvent)=>{
      if(r.finished!==undefined)return;
      r.progress.phase=phaseFor[event.kind];
      if(event.kind==='repair') {r.progress.repairs++;counts.repairs++;}
      if(event.kind==='tool_decision') {
        if(event.decision==='execute'){r.progress.reads++;counts.reads++;}
        else {r.progress.blocked++;counts.blocked++;}
      }
    };
    try{
      const result=await diagnose(structuredClone(dataset.diagnosisCase),createSnapshotReadTools(dataset,r.inputVersion),{
        synthetic:dataset.synthetic,provenance:dataset.provenance??'unverified-user-json',
        contextTokenCounter:options.contextTokenCounter,signal:r.controller.signal,onTrace,
      });
      if(r.finished!==undefined)return;
      if(!sameSnapshot(dataset,result))return finish(r,'failed','inconsistent');
      const report={...structuredClone(result),outcome:businessOutcome(result),figures:operatorFigures(result),
        sourceDeclaration:r.sourceDeclaration,runId:r.runId,inputVersion:r.inputVersion};
      const board={...dashboard(report),sourceDeclaration:r.sourceDeclaration};
      if(performance.now()-r.started>=runTimeoutMs)return finish(r,'failed','deadline');
      r.report=report;
      r.dashboard=board;
      finish(r,'completed');
    }catch{
      finish(r,'failed','execution');
    }finally{
      r.controller=undefined;
      occupied--;
      schedule();
    }
  }
  function schedule() {
    if(stopped||scheduled)return;
    scheduled=true;
    queueMicrotask(()=>{
      scheduled=false;
      while(!stopped&&occupied<maxConcurrent){
        const next=queued()[0];
        if(!next)break;
        occupied++;
        peak=Math.max(peak,occupied);
        void execute(next);
      }
    });
  }

  function receipt(r:RunRecord,replayed:boolean){
    return {...summarize(r),statusUrl:'/api/runs/'+r.runId,...retention,replayed};
  }
  function overload() : never {
    counts.rejected++;
    throw new HttpRequestError(429,'Run capacity is full; retry later',undefined,'CAPACITY');
  }
  function submit(dataset:BusinessDataset,keyHeader?:string|string[],expected?:string|string[]){
    if(stopped) throw new HttpRequestError(503,'Run service is stopping');
    const key=submissionKey(keyHeader);
    const inputVersion=versionOf(dataset);
    if(expected!==undefined&&expected!==inputVersion){
      counts.preconditionFailed++;
      throw new HttpRequestError(412,'Input no longer matches preflight',undefined,'INPUT_CHANGED');
    }
    const now=performance.now();
    if(key){
      for(const [k,b] of bindings){
        if(b.expiresAt<=now&&!records.has(b.runId))bindings.delete(k);
      }
      const previous=bindings.get(key);
      if(previous){
        if(previous.version!==inputVersion){
          counts.conflicts++;
          throw new HttpRequestError(409,'Key belongs to a different input',undefined,'KEY_CONFLICT');
        }
        const existing=records.get(previous.runId);
        if(!existing){
          counts.expiredKeys++;
          throw new HttpRequestError(410,'The previous run is no longer available',undefined,'KEY_EXPIRED');
        }
        counts.replayed++;
        return receipt(existing,true);
      }
      if(bindings.size>=maxKeys)overload();
    }

    const snapshot=structuredClone(dataset);
    // No awaits between the key check and registration. Only evict finished records.
    if(records.size>=maxRecords){
      const oldest=[...records.values()].filter(x=>x.finished!==undefined)
        .sort((a,b)=>a.finished!-b.finished!)[0];
      if(!oldest)overload();
      records.delete(oldest.runId);
      counts.evictions++;
    }
    const {caseId,storeId,skuId}=dataset.diagnosisCase;
    const row:RunRecord={
      runId:'run-'+randomUUID(),status:'queued',createdAt:new Date().toISOString(),created:now,
      startedAt:null,finishedAt:null,caseId,storeId,skuId,inputVersion,dataset:snapshot,
      progress:{phase:'queued',reads:0,repairs:0,blocked:0},sourceDeclaration:declarationOf(dataset),
    };
    if(key){
      row.binding={runId:row.runId,version:inputVersion,expiresAt:Infinity};
      bindings.set(key,row.binding);
    }
    records.set(row.runId,row);
    counts.accepted++;
    schedule();
    return receipt(row,false);
  }
  return {
    submit,
    list:()=>({runs:[...records.values()].reverse().map(summarize),count:records.size,maxRecords,...retention}),
    get(runId:string){
      const r=records.get(runId);
      return r?{...summarize(r),...retention,
        ...(r.status==='completed'?{report:r.report,dashboard:r.dashboard}:{}),
        ...(r.status==='failed'?{error:r.error}:{})}:null;
    },
    cancel(runId:string){
      const r=records.get(runId);
      if(!r)throw new HttpRequestError(404,'Run not found');
      if(r.status==='completed'||r.status==='failed')throw new HttpRequestError(409,'Run already finished',undefined,'ALREADY_FINISHED');
      finish(r,'cancelled');
      return summarize(r);
    },
    operations(){
      return {startedAt,counts:{...counts},capacity:{maxConcurrent,occupied,peak,queued:queued().length,
        running:[...records.values()].filter(r=>r.status==='running').length,maxRecords,retained:records.size},
        latency:{unit:'ms',window:200,queue:latency(times.map(t=>t.queue)),run:latency(times.map(t=>t.run))},
        keyRetentionMs,runTimeoutMs};
    },
    stop(){
      stopped=true;
      for(const r of queued())finish(r,'failed','shutdown');
    },
  };
}
