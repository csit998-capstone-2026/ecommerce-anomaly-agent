import {createReplayIndex,type Binding} from './replay-index.ts';
import { publicMatch } from './public-versions.ts';
import { createIntegrityTotals,createJobAudit,checkSnapshotReads } from './read-integrity.ts';
import type { ReadLifetime } from './read-lifetime.ts';
import { createReadTelemetry,createReadTrail } from './read-telemetry.ts';
import type { OperatorFigures } from './measurements.ts';
import type { ScreenReview } from './screen-review.ts';
import type { CompletionView } from './completion-view.ts';
import type { WeekdayReview } from './weekday-review.ts';
import { createAdmission } from './admission.ts';
import { publicationAudit,seal } from './publication.ts';
import { randomUUID } from 'node:crypto';
import { diagnoseWithTools, type AgentTraceEvent, type DiagnosisReport } from '../agent/diagnose.ts';
import type { BusinessDataset } from '../data/json-tools.ts';
import { createSnapshotReadTools } from '../data/snapshot-tools.ts';
import type { buildDashboard } from '../server.ts';
import { buildSupplementPlan, applySupplement, changedSlots, type SupplementPlan, type Revision } from './supplements.ts';
import { HttpRequestError, submissionKey, versionOf, digestOf } from './requests.ts';
import type { BusinessOutcome } from './business-state.ts';

export interface RunStoreOptions {
  maxRecords?: number;
  maxConcurrent?: number;
  runTimeoutMs?: number;
  queueTimeoutMs?: number;
  maxBodyReads?: number;
  keyRetentionMs?: number;
  maxKeys?: number;
  diagnose?: typeof diagnoseWithTools;
  /** Installation-only provider, never read from an uploaded dataset. */
  snapshotProvider?: typeof createSnapshotReadTools;
  contextTokenCounter?: (text: string) => number;
}

function declarationOf(dataset: BusinessDataset, inputVersion:string) {
  return { synthetic:dataset.synthetic ?? null, provenance:dataset.provenance ?? null,
    authenticated:false as const, ...publicMatch(inputVersion) };
}

type RunStatus = 'queued'|'running'|'completed'|'failed'|'cancelled';
type Phase = 'queued'|'starting'|'reading'|'repairing'|'ranking'|'verifying'|'reporting'|'completed'|'failed'|'cancelled';
type FailureCode = 'tool_deadline'|'deadline'|'queue_deadline'|'inconsistent'|'execution'|'shutdown';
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
  revision?:Revision;
  supplementPlan?:SupplementPlan;
  successorRunId?:string;
  sourceDeclaration:ReturnType<typeof declarationOf>;
  integrity:ReturnType<typeof createJobAudit>;
  readTrail:ReturnType<typeof createReadTrail>;
  progress:{phase:Phase; reads:number; repairs:number; blocked:number};
  report?:DiagnosisReport & { revision?:Revision; sourceDeclaration:ReturnType<typeof declarationOf>; runId:string; inputVersion:string; outcome:BusinessOutcome; figures:OperatorFigures; sensitivity:ScreenReview; weekdays:WeekdayReview; completion:CompletionView };
  dashboard?:ReturnType<typeof buildDashboard> & {sourceDeclaration:ReturnType<typeof declarationOf>};
  error?:string;
  failureCode?:FailureCode;
  bindings:Binding[];
  reusable:boolean;
  controller?:AbortController;
  timer?:ReturnType<typeof setTimeout>;
}

const retention = {ephemeral:true,retention:'memory-only; lost on server restart'};
const failureMessages:Record<FailureCode,string> = {
  queue_deadline:'等待时间已超出上限，任务未执行。请在运行状态中查看当前负载后重试。',
  tool_deadline:'指标读取超时，未生成诊断报告。请核对数据源，在运行状态中确认读取已退出后重试。',
  deadline:'任务超时，已停止等待。请检查数据源后重新诊断。',
  execution:'诊断任务失败，请检查数据或稍后重试。',
  shutdown:'服务已关闭，任务未完成。重启后请重新导入数据。',
  inconsistent:'本次核对发现数据不一致，结果已隔离。请保留原报表，核对数据源版本和读取权限后再试。'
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

export function createRunStore(dashboard:typeof buildDashboard,options:RunStoreOptions={}) {
  const maxRecords=options.maxRecords??20;
  const maxConcurrent=options.maxConcurrent??Math.min(2,maxRecords);
  const runTimeoutMs=options.runTimeoutMs??120_000;
  const queueTimeoutMs=options.queueTimeoutMs??120_000;
  const maxBodyReads=options.maxBodyReads??16;
  const keyRetentionMs=options.keyRetentionMs??600_000;
  const maxKeys=options.maxKeys??4096;
  if(!Number.isInteger(maxRecords)||maxRecords<1||maxRecords>100||
      !Number.isInteger(maxConcurrent)||maxConcurrent<1||maxConcurrent>maxRecords||
      !Number.isInteger(maxKeys)||maxKeys<=maxRecords||maxKeys>100_000||
      !Number.isInteger(runTimeoutMs)||runTimeoutMs<1||runTimeoutMs>3_600_000||
      !Number.isInteger(queueTimeoutMs)||queueTimeoutMs<1||queueTimeoutMs>3_600_000||
      !Number.isInteger(maxBodyReads)||maxBodyReads<1||maxBodyReads>128||
      !Number.isInteger(keyRetentionMs)||keyRetentionMs<1||keyRetentionMs>86_400_000) {
    throw new Error('Invalid run store capacity or deadline');
  }
  const diagnose=options.diagnose??diagnoseWithTools;
  const records=new Map<string,RunRecord>();
  const bindings=createReplayIndex(maxKeys);
  const receipts={found:0,unknown:0,gone:0,conflicts:0};
  // One owner per record, plus one rollover key. At full key capacity
  // this guarantees that some protected key has a finite release time.
  const sharing={activeJoins:0,reportJoins:0,guardedCancels:0,aliasLimit:maxKeys-maxRecords-1,refused:0};
  const aliasCount=()=>[...records.values()].reduce((n,row)=>n+Math.max(0,row.bindings.length-1),0);
  const startedAt=new Date().toISOString();
  const times:{queue:number;run:number}[]=[];
  const counts={accepted:0,revisions:0,completed:0,cancelled:0,failed:0,timedOut:0,queueTimedOut:0,replayed:0,
    conflicts:0,expiredKeys:0,evictions:0,rejected:0,preconditionFailed:0,reads:0,repairs:0,blocked:0};
  let scheduled=false,stopped=false;
  const queued=()=>[...records.values()].filter(r=>r.status==='queued');

  const telemetry=createReadTelemetry();
  const integrity=createIntegrityTotals();
  function toolsFor(dataset:BusinessDataset,version:string,audit:ReturnType<typeof createJobAudit>,lifetime:ReadLifetime,trail?:RunRecord['readTrail']){
    // Keep the intake copy independent from any configured provider.
    const tools=options.snapshotProvider?options.snapshotProvider(structuredClone(dataset),version):
      createSnapshotReadTools(dataset,version);
    return telemetry.observe(checkSnapshotReads(dataset,version,tools,integrity,audit).tools,lifetime,trail);
  }
  const admission=createAdmission(maxConcurrent,maxBodyReads,runTimeoutMs,()=>queued().length>0,schedule);

  function summarize(r:RunRecord) {
    const now=performance.now();
    return {
      runId:r.runId,status:r.status,createdAt:r.createdAt,startedAt:r.startedAt,finishedAt:r.finishedAt,
      caseId:r.caseId,storeId:r.storeId,skuId:r.skuId,sourceDeclaration:r.sourceDeclaration,
      progress:{...r.progress},inputVersion:r.inputVersion,integrity:structuredClone(r.integrity),
      ...(r.bindings.length>1?{shared:true}:{}),
      queuePosition:r.status==='queued'?queued().indexOf(r)+1:null,
      queueMs:round((r.started??r.finished??now)-r.created),
      elapsedMs:r.started===undefined?null:round((r.finished??now)-r.started),
      ...(r.failureCode?{failureCode:r.failureCode}:{}),
      ...(r.revision?{parentRunId:r.revision.parentRunId,revisionNumber:r.revision.sequence}:{}),
      ...(r.status==='completed'&&r.report?{outcome:r.report.outcome}:{}),
    };
  }

  function finish(r:RunRecord,status:'completed'|'failed'|'cancelled',code?:FailureCode) {
    if(r.finished!==undefined) return;
    const now=performance.now();
    r.finished=now;
    r.readTrail.close();
    r.finishedAt=new Date().toISOString();
    r.status=status;
    r.progress.phase=status;
    counts[status]++;
    if(r.timer) clearTimeout(r.timer);
    for(const binding of r.bindings)binding.expiresAt=now+keyRetentionMs;
    if(code) {r.failureCode=code;r.error=failureMessages[code];}
    if(code==='deadline'||code==='queue_deadline'||code==='tool_deadline') counts.timedOut++;
    if(code==='queue_deadline')counts.queueTimedOut++;
    if(r.started!==undefined){
      times.push({queue:round(r.started-r.created),run:round(now-r.started)});
      if(times.length>200)times.shift();
    }
    if(status!=='completed'||!r.supplementPlan?.total)r.dataset=undefined;
    if(status!=='completed'&&r.revision){
      const parent=records.get(r.revision.parentRunId);
      if(parent?.successorRunId===r.runId)parent.successorRunId=undefined;
    }
    // Seal the transition before the adapter's abort callback can run.
    if(status==='cancelled'||code==='deadline'||code==='shutdown') r.controller?.abort();
  }

  function prepareViews(result:DiagnosisReport,inputVersion:string,sourceDeclaration:RunRecord['sourceDeclaration']){
    // Compute all display measures once on the sealed input, for both publication paths.
    const snapshot=structuredClone(result);
    const board={...dashboard(snapshot),sourceDeclaration};
    const {outcome,figures,sensitivity,weekdays,completion}=board.run;
    const report={...snapshot,inputVersion,sourceDeclaration,outcome,figures,sensitivity,weekdays,completion};
    return {report,board};
  }
  async function execute(r:RunRecord,release:()=>void) {
    const dataset=r.dataset!;
    clearTimeout(r.timer);

    r.status='running';
    const started=performance.now();
    r.started=started;
    r.startedAt=new Date().toISOString();
    r.controller=new AbortController();
    const lifetime=telemetry.open(r.controller.signal);
    r.progress.phase='starting';
    r.timer=setTimeout(()=>finish(r,'failed','deadline'),runTimeoutMs);
    const ended=()=>{
      if(r.finished===undefined && performance.now()-started>=runTimeoutMs)finish(r,'failed','deadline');
      return r.finished!==undefined;
    };
    const validation=publicationAudit(options.contextTokenCounter);
    const onTrace=(event:AgentTraceEvent)=>{
      if(ended())return;
      validation.observe(event);
      r.progress.phase=phaseFor[event.kind];
      if(event.kind==='repair') {r.progress.repairs++;counts.repairs++;}
      if(event.kind==='tool_decision') {
        if(event.decision==='execute'){r.progress.reads++;counts.reads++;}
        else {
          r.progress.blocked++;counts.blocked++;
          if(event.metric&&event.decision)r.readTrail.hold(event.metric,event.decision);
        }
      }
    };
    try{
      const readTools=toolsFor(dataset,r.inputVersion,r.integrity,lifetime,r.readTrail);
      if(ended())return;
      const result=await diagnose(structuredClone(dataset.diagnosisCase),readTools,{
        synthetic:dataset.synthetic,provenance:dataset.provenance??'unverified-user-json',
        contextTokenCounter:validation.count,signal:r.controller.signal,onTrace,
      });
      if(ended())return;
      const consistent=!r.integrity.unresolved&&validation.accepts(dataset,result);
      if(ended())return;
      if(!consistent)return finish(r,'failed','inconsistent');
      const {report:base,board}=prepareViews(result,r.inputVersion,r.sourceDeclaration);
      const report={...base,runId:r.runId,...(r.revision?{revision:r.revision}:{})};
      if(ended())return;
      const plan=buildSupplementPlan(report,r.inputVersion);
      // An optional teaching counterfactual. Only the exact bundled calendar
      // gets these two suggested values, never a customer upload with similar dates.
      if(report.synthetic===true&&r.inputVersion==='e95e055f2d6da14806812238859fdbf76ab84067d4490cc1e0cc4b6215c2136c'){
        const missing=['2026-01-31','2026-02-01'];
        if(missing.every(d=>plan.slots.some(slot=>slot.metric==='units_sold'&&slot.observedDate===d))){
          plan.demo={source:'合成周末成交复核',sourceUpdatedAt:'2026-02-02T02:00:00Z',fetchedAt:'2026-02-02T02:15:00Z',
            entries:missing.map(observedDate=>({metric:'units_sold',observedDate,value:100}))};
        }
      }
      seal(plan);
      seal(report);
      seal(board);
      // Publish all views together only after sealing, including slow presentation work.
      if(ended())return;
      r.supplementPlan=plan;
      r.report=report;
      r.dashboard=board;
      finish(r,'completed');
    }catch{
      if(!ended())finish(r,'failed',r.integrity.unresolved?'inconsistent':lifetime.timedOut?'tool_deadline':'execution');
    }finally{
      r.controller=undefined;
      lifetime.close(release);
    }
  }
  function schedule() {
    if(stopped||scheduled||!queued().length)return;
    scheduled=true;
    // Do not drain a whole queue of synchronous snapshots before polling for I/O.
    setImmediate(()=>{
      scheduled=false;
      let slots=maxConcurrent;
      while(!stopped&&slots>0){
        const next=queued()[0];
        if(!next)break;
        if(performance.now()-next.created>=queueTimeoutMs){
          finish(next,'failed','queue_deadline');
          continue;
        }
        const release=admission.take();
        if(!release)break;
        slots--;
        void execute(next,release);
      }
    });
  }

  function receipt(r:RunRecord,replayed:boolean,reuse?:'active'|'report'){
    return {...summarize(r),statusUrl:'/api/runs/'+r.runId,...retention,replayed,...(reuse?{reuse}:{})};
  }
  function overload() : never {
    counts.rejected++;
    throw new HttpRequestError(429,'Run capacity is full; retry later',undefined,'CAPACITY');
  }
  function submit(dataset:BusinessDataset,keyHeader?:string|string[],expected?:string|string[],policy?:string|string[]){
    if(stopped) throw new HttpRequestError(503,'Run service is stopping');
    const key=submissionKey(keyHeader);
    if(policy!==undefined){
      if(policy!=='reuse'&&policy!=='fresh')throw new HttpRequestError(400,'Unsupported run policy',undefined,'INVALID_POLICY');
      if(!key||expected===undefined)throw new HttpRequestError(428,'Sharing requires a key and a version',undefined,'INPUT_REQUIRED');
    }
    const inputVersion=versionOf(dataset);
    if(expected!==undefined&&expected!==inputVersion){
      counts.preconditionFailed++;
      throw new HttpRequestError(412,'Input no longer matches preflight',undefined,'INPUT_CHANGED');
    }
    const intent='run/'+inputVersion;
    const prior=replay(key,intent);
    if(prior)return prior;
    if(!policy)return register(dataset,key,inputVersion,intent);

    // Only an opted-in root can be shared. Supersede it on a successful
    // admission so an older result can never become current again.
    const current=[...records.values()].find(r=>r.reusable&&r.inputVersion===inputVersion);
    if(policy==='reuse'&&current&&!current.successorRunId&&
        (current.status==='running'||current.status==='queued'||current.status==='completed')){
      if(aliasCount()>=sharing.aliasLimit){
        counts.rejected++;
        sharing.refused++;
        throw new HttpRequestError(429,'Shared receipt allowance is full',undefined,'SHARE_CAPACITY');
      }
      const binding=bindings.add(key!,current.runId,intent);
      current.bindings.push(binding);
      const complete=current.status==='completed';
      if(complete){
        // A late alias has its own protection deadline, independent of older keys.
        binding.expiresAt=performance.now()+keyRetentionMs;
        sharing.reportJoins++;
      }else sharing.activeJoins++;
      return receipt(current,false,complete?'report':'active');
    }
    const next=register(dataset,key,inputVersion,intent,undefined,true);
    if(current)current.reusable=false;
    return next;
  }
  // No receipt lookup ever registers a key, changes expiry or schedules work.
  function findReceipt(body:unknown,keyHeader?:string|string[]){
    const key=submissionKey(keyHeader);
    if(!key)throw new HttpRequestError(428,'Idempotency key required',undefined,'KEY_REQUIRED');
    if(!body||typeof body!=='object'||!Object.hasOwn(body,'intentVersion')||Object.keys(body).length!==1)
      throw new HttpRequestError(400,'Expected intentVersion only');
    const {intentVersion} = body as {intentVersion:unknown};
    if(typeof intentVersion!=='string'||!/^[0-9a-f]{64}$/.test(intentVersion))
      throw new HttpRequestError(400,'Invalid intent version');
    const existing=bindings.get(key,performance.now());
    if(!existing){
      receipts.unknown++;
      throw new HttpRequestError(404,'No matching receipt retained',undefined,'UNKNOWN_RECEIPT');
    }
    const kind=existing.intent.startsWith('run/')?'diagnosis' as const:'supplement' as const;
    if(existing.intent!==(kind==='diagnosis'?'run/':'')+intentVersion){
      receipts.conflicts++;
      throw new HttpRequestError(409,'Receipt belongs to another intent',undefined,'KEY_CONFLICT');
    }
    const row=records.get(existing.runId);
    if(!row){
      receipts.gone++;
      throw new HttpRequestError(410,'Original record expired',undefined,'KEY_EXPIRED');
    }
    receipts.found++;
    return {kind,intentVersion,runId:row.runId,inputVersion:row.inputVersion,status:row.status};
  }
  function replay(key:string|undefined,intent:string){
    const now=performance.now();
    if(key){
      const previous=bindings.get(key,now);
      if(previous){
        if(previous.intent!==intent){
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
      try{bindings.requireSpace(now)}
      catch(error){counts.rejected++;throw error}
    }

  }
  function register(dataset:BusinessDataset,key:string|undefined,inputVersion:string,intent:string,revision?:Revision,reusable=false) {
    const now=performance.now();
    const snapshot=structuredClone(dataset);
    // No awaits between the key check and registration. Only evict finished records.
    if(records.size>=maxRecords){
      const oldest=[...records.values()].filter(x=>x.finished!==undefined)
        .sort((a,b)=>a.finished!-b.finished!)[0];
      if(!oldest)overload();
      for(const binding of oldest.bindings)bindings.evict(binding,now);
      records.delete(oldest.runId);
      counts.evictions++;
    }
    const {caseId,storeId,skuId}=dataset.diagnosisCase;
    const row:RunRecord={
      runId:'run-'+randomUUID(),status:'queued',createdAt:new Date().toISOString(),created:now,
      startedAt:null,finishedAt:null,caseId,storeId,skuId,inputVersion,dataset:snapshot,revision,bindings:[],reusable,
      integrity:createJobAudit(),readTrail:createReadTrail(),progress:{phase:'queued',reads:0,repairs:0,blocked:0},sourceDeclaration:seal(declarationOf(dataset,inputVersion)),
    };
    if(key){
      row.bindings.push(bindings.add(key,row.runId,intent));
    }
    row.timer=setTimeout(()=>finish(row,'failed','queue_deadline'),queueTimeoutMs);
    records.set(row.runId,row);
    counts.accepted++;
    schedule();
    return receipt(row,false);
  }
  function prepare(parentRunId:string,expected:string|string[]|undefined,body:unknown){
    if(stopped)throw new HttpRequestError(503,'Run service is stopping');
    if(!expected)throw new HttpRequestError(428,'Original version required',undefined,'INPUT_REQUIRED');
    const parent=records.get(parentRunId);
    if(!parent)throw new HttpRequestError(404,'Original run not found',undefined,'RUN_GONE');
    if(parent.inputVersion!==expected){
      counts.preconditionFailed++;
      throw new HttpRequestError(412,'Original version changed',undefined,'INPUT_CHANGED');
    }
    if(parent.successorRunId){
      counts.conflicts++;
      throw new HttpRequestError(409,'A review already exists',undefined,'HAS_SUCCESSOR');
    }
    const {dataset:source,report,supplementPlan:plan}=parent;
    if(!report||parent.status!=='completed'||!source||!plan?.total){
      throw new HttpRequestError(409,'No eligible entries on the original run',undefined,'NO_GAPS');
    }
    const dataset=applySupplement(source,plan,body);
    const changes=changedSlots(plan,body);
    const revision:Revision={parentRunId,parentVersion:expected,sequence:(parent.revision?.sequence??0)+1,
      previous:{outcome:report.outcome,changeRatio:report.salesSummary.changeRatio,
        cause:report.outcome==='investigate'?(report.verification.initialCause??report.ranking[0]?.cause??null):null,
        missing:plan.total},
      changes};
    return {parent,dataset,revision,inputVersion:versionOf(dataset)};
  }
  function preview(parentRunId:string,body:unknown,expected?:string|string[]){
    const {revision,inputVersion}=prepare(parentRunId,expected,body);
    const intentVersion=digestOf(['supplement',parentRunId,expected,inputVersion,body]);
    return {parentRunId,parentVersion:revision.parentVersion,inputVersion,intentVersion,changes:revision.changes};
  }
  function supplement(parentRunId:string,body:unknown,keyHeader?:string|string[],
    expected?:string|string[],childVersion?:string|string[]){
    if(stopped)throw new HttpRequestError(503,'Run service is stopping');
    const key=submissionKey(keyHeader);
    if(!key||!expected||!childVersion)throw new HttpRequestError(428,'Both versions and a key are required',undefined,'INPUT_REQUIRED');
    const intent=digestOf(['supplement',parentRunId,expected,childVersion,body]);
    // Retry even if the parent has just been evicted. No new branch is allowed.
    const prior=replay(key,intent);
    if(prior)return prior;
    const {parent,dataset,revision,inputVersion}=prepare(parentRunId,expected,body);
    if(childVersion!==inputVersion){
      counts.preconditionFailed++;
      throw new HttpRequestError(412,'Review has changed since preview',undefined,'REVISION_CHANGED');
    }
    // prepare, successor exclusion and registration share one synchronous turn.
    const accepted=register(dataset,key,inputVersion,intent,seal(revision));
    parent.successorRunId=accepted.runId;
    counts.revisions++;
    return accepted;
  }
  function diagnoseNow(dataset:BusinessDataset,expected?:string|string[],disconnected?:AbortSignal){
    const inputVersion=versionOf(dataset);
    if(expected!==undefined&&expected!==inputVersion){
      counts.preconditionFailed++;
      throw new HttpRequestError(412,'Input no longer matches preflight',undefined,'INPUT_CHANGED');
    }
    let lifetime:ReadLifetime|undefined;
    return admission.immediate(async (signal,checkpoint)=>{
      const reads=telemetry.open(signal);
      lifetime=reads;
      const input=structuredClone(dataset);
      const audit=createJobAudit();
      const validation=publicationAudit(options.contextTokenCounter);
      const readTools=toolsFor(input,inputVersion,audit,reads);
      checkpoint();
      signal.throwIfAborted();
      const inconsistent=()=>new HttpRequestError(500,'Inconsistent diagnosis result',undefined,'INCONSISTENT_REPORT');
      let result:DiagnosisReport;
      try{
        result=await diagnose(structuredClone(input.diagnosisCase),readTools,{
          synthetic:input.synthetic,provenance:input.provenance??'unverified-user-json',signal,
          onTrace:event=>{checkpoint();if(!signal.aborted)validation.observe(event)},
          contextTokenCounter:validation.count,
        });
      }catch(error){
        if(audit.unresolved)throw inconsistent();
        if(reads.timedOut)throw new HttpRequestError(504,failureMessages.tool_deadline,undefined,'TOOL_DEADLINE');
        throw error;
      }
      signal.throwIfAborted();
      if(audit.unresolved||!validation.accepts(input,result))throw inconsistent();
      const sourceDeclaration=declarationOf(input,inputVersion);
      const {report,board}=prepareViews(result,inputVersion,sourceDeclaration);
      return {inputVersion,sourceDeclaration,report,dashboard:board,integrity:audit};
    },disconnected,release=>lifetime?lifetime.close(release):release());
  }

  function stop(){
    stopped=true;
    admission.stop();
    for(const r of queued())finish(r,'failed','shutdown');
  }
  async function drain(graceMs:number){
    const drained=await admission.drain(graceMs);
    const {capacity,ingress}=admission.stats(0);
    const result=Object.freeze({drained,pendingTasks:capacity.occupied,
      pendingUploads:ingress.active,pendingReads:telemetry.snapshot().active});
    if(!drained){
      for(const r of records.values())if(r.status==='running')finish(r,'failed','shutdown');
      admission.interrupt();
    }
    return result;
  }
  let closing:ReturnType<typeof drain>|undefined;
  function shutdown(graceMs=5000){
    if(!Number.isInteger(graceMs)||graceMs<0||graceMs>60000)throw RangeError('Invalid shutdown grace period');
    stop();
    return closing??=drain(graceMs);
  }

  return {
    submit,preview,supplement,findReceipt,diagnoseNow,receive:admission.receive,immediate:admission.immediate,
    list:()=>({runs:[...records.values()].reverse().map(summarize),count:records.size,maxRecords,...retention}),
    get(runId:string){
      const r=records.get(runId);
      return r?{...summarize(r),...retention,readTrail:r.readTrail.snapshot(),
        ...(r.status==='completed'?{report:r.report,dashboard:r.dashboard,supplementPlan:r.supplementPlan,
          ...(r.successorRunId?{successorRunId:r.successorRunId}:{})}:{}),
        ...(r.status==='failed'?{error:r.error}:{})}:null;
    },
    cancel(runId:string,confirmation?:string|string[]){
      const r=records.get(runId);
      if(!r)throw new HttpRequestError(404,'Run not found');
      if(r.status==='completed'||r.status==='failed')throw new HttpRequestError(409,'Run already finished',undefined,'ALREADY_FINISHED');
      if(r.status!=='cancelled'&&r.bindings.length>1&&confirmation!==runId){
        sharing.guardedCancels++;
        throw new HttpRequestError(409,'Other requests are using this run',undefined,'SHARED_RUN');
      }
      finish(r,'cancelled');
      return summarize(r);
    },
    operations(){
      const {direct,ingress,capacity}=admission.stats([...records.values()].filter(r=>r.status==='running').length);
      const retainedAliases=aliasCount();
      return {startedAt,counts:{...counts},keys:bindings.stats(performance.now()),receipts:{...receipts},
        sharing:{...sharing,retainedAliases},integrity:structuredClone(integrity),direct,ingress,adapters:telemetry.snapshot(),
        capacity:{...capacity,queued:queued().length,maxRecords,retained:records.size},
        latency:{unit:'ms',window:200,queue:latency(times.map(t=>t.queue)),run:latency(times.map(t=>t.run))},
        keyRetentionMs,runTimeoutMs,queueTimeoutMs};
    },
    stop,shutdown,
  };
}
