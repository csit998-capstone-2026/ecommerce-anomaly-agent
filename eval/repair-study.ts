import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {diagnoseWithTools,type DiagnosisReport,type ReadOnlyDiagnosisTools} from '../src/agent/diagnose.ts';
import type {Metric,Observation} from '../src/domain/contracts.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import type {BusinessDataset} from '../src/data/json-tools.ts';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {businessOutcome} from '../src/runtime/business-state.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {checkSnapshotReads} from '../src/runtime/read-integrity.ts';
import {publicationAudit} from '../src/runtime/publication.ts';

export const inputs=[
  ...Array.from({length:6},(_,i)=>'data/mock-v1/files/examples/sample-0'+(i+1)+'.json'),
  ...['basket','gap','joint','steady','timing'].map(name=>'data/rehearsal/'+name+'.json'),
  'data/uci-replay/example.json',
];
const root=new URL('../',import.meta.url);
export async function loadStudyInputs(){
  return Promise.all(inputs.map(async path=>acceptBusinessInput(JSON.parse(await readFile(new URL(path,root),'utf8')))));
}

const policies=['late','restart','single','local'] as const;
const faults=['clean','reverse','error','omit','alter','duplicate','both','approval'] as const;
type Fault=typeof faults[number];
type Policy=typeof policies[number];
interface Read {
  metric:Metric;
  path:'index'|'scan'|'adapter';
  cost:number;
  faulted:boolean;
  round:number;
}
type Group='controls'|'recoverable'|'denied';
type Scenario={fault:Fault;metric?:Metric;group:Group};
type State='matched'|'isolated'|'held'|'wrong';
type Trial={result:DiagnosisReport|null;published:boolean;calls:number;work:number;scans:number;
  repairs:number;restarts:number;costViolations:number;forbidden:number;ledger:Read[]};
type Row=Scenario&{sample:number;results:Record<Policy,Omit<Trial,'result'|'published'>&{state:State}>};
function groupOf(fault:Fault):Group{
  if(fault==='clean'||fault==='reverse')return 'controls';
  if(fault==='both'||fault==='approval')return 'denied';
  return 'recoverable';
}

// These interventions affect only the adapter return, never the authoritative input, policy or reference.
function perturb(batch:Observation[],fault:Fault){
  if(fault==='reverse')return batch.toReversed();
  if(fault==='error')throw Error('controlled read interruption');
  const i=batch.findIndex(row=>row.status==='ok'&&row.value!==null);
  if(i<0)throw Error('No eligible row');
  if(fault==='duplicate')return [...batch,{...batch[i]!}];
  if(fault==='alter'){
    const row=batch[i]!;
    row.value=row.metric==='promotion_active'?1-row.value!:row.value!+1;
    return batch;
  }
  return batch.toSpliced(i,1);
}

export async function runTrial(data:BusinessDataset,policy:Policy,fault:Fault,target?:Metric):Promise<Trial>{
  const version=versionOf(data);
  const ledger:Read[]=[];
  const failed=new Set<Metric>();
  let calls=0,work=0,repairs=0,restarts=0,forbidden=0,costViolations=0;
  let injected=false,result:DiagnosisReport|null=null;
  for(let round=0;round<=(policy==='restart'?1:0);round++){
    const initial=createSnapshotReadTools(data,version);
    const original=initial.routing!;
    const recovering=new Set(failed);
    if(round>0)restarts++;
    const paths=original.routes.filter(route=>policy!=='single'||route.kind==='index');
    const spent=new Map<Metric,number>();
    const routes=paths.map(route=>{
      const read=route.adapter.queryMetric;
      const blocked=(m:Metric)=>m===target&&route.kind==='scan'&&fault==='approval';
      return {...route,adapter:{...route.adapter,
        sourceActive:(m:Metric)=>!(recovering.has(m)&&route.kind==='index')&&route.adapter.sourceActive(m),
        queryPolicy:(m:Metric)=>blocked(m)?{businessRisk:1,prerequisiteMet:true}:route.adapter.queryPolicy(m),
        queryMetric(metric:Metric,signal?:AbortSignal){
          const cost=route.cost(metric);
          calls++;work+=cost;
          if(blocked(metric))forbidden++;
          const next=(spent.get(metric)??0)+cost;
          spent.set(metric,next);
          if(next>original.budget(metric))costViolations++;
          const damaged=fault==='reverse'||(metric===target&&fault!=='clean'&&
            (fault==='both'||(!injected&&route.kind==='index')));
          ledger.push({metric,path:route.kind,cost,faulted:damaged,round});
          if(damaged)injected=true;
          const items=read(metric,signal);
          if(!Array.isArray(items))throw Error('Expected a local synchronous snapshot');
          return damaged?perturb(items,fault):items;
        },
      }};
    });
    const raw:ReadOnlyDiagnosisTools={...initial,routing:{...original,routes}};
    const guard=policy==='late'?undefined:checkSnapshotReads(data,version,raw);
    const prepared=guard?.tools??raw;
    const routing=prepared.routing!;
    // Register an attempted failure from the actual tool result, never from the scenario answer.
    const tools={...prepared,routing:{...routing,routes:routing.routes.map(route=>({...route,adapter:{
      ...route.adapter,queryMetric(m:Metric,s?:AbortSignal){
        try{
          const rows=route.adapter.queryMetric(m,s);
          if(!Array.isArray(rows))throw Error('Unexpected asynchronous local tool');
          failed.delete(m);
          return rows;
        }catch(e){failed.add(m);throw e}
      }
    }}))}};
    const watch=publicationAudit();
    let report:DiagnosisReport|undefined;
    try{
      report=await diagnoseWithTools(structuredClone(data.diagnosisCase),tools,{
        provenance:data.provenance,synthetic:data.synthetic,maxRepairRounds:policy==='restart'?0:1,
        onTrace:e=>{if(e.kind==='repair')repairs++;watch.observe(e)},
      });
    }catch(error){
      if(!failed.size)throw error;
    }
    if(policy==='restart'&&!round&&failed.size)continue;
    if(report&&!guard?.audit.unresolved&&(!round||!failed.size)&&watch.accepts(data,report))result=report;
    break;
  }
  if(versionOf(data)!==version)throw Error('Input changed');
  return {calls,work,repairs,restarts,forbidden,costViolations,ledger,
    scans:ledger.filter(r=>r.path==='scan').length,result,published:Boolean(result)};
}

function fingerprint(report:DiagnosisReport){
  // Physical attempts and the order of independent metric arrivals may differ.
  const rows=report.observations.toSorted((a,b)=>a.observationId<b.observationId?-1:a.observationId>b.observationId?1:0);
  return hash('sha256',JSON.stringify([report.diagnosisCase,rows,businessOutcome(report),report.salesSummary,
    report.ranking,report.verification,report.evidence,report.recommendation,report.context]));
}
async function referenceFor(input:BusinessDataset){
  const baseline=await runTrial(input,'late','clean');
  if(!baseline.result)throw Error('No clean reference');
  return baseline.result;
}
export async function planScenarios(data:BusinessDataset,reference?:DiagnosisReport){
  const clean=reference??await referenceFor(data);
  const list:Scenario[]=[{fault:'clean',group:'controls'},{fault:'reverse',group:'controls'}];
  for(const metric of new Set(clean.queriedMetrics)){
    if(!data.observations.some(row=>row.metric===metric&&row.status==='ok'&&row.value!==null))continue;
    for(const fault of faults.slice(2))list.push({fault,metric,group:groupOf(fault)});
  }
  return list;
}

export async function compareStrategies(data:BusinessDataset,sample:number,fault:Fault,metric?:Metric,
  reference?:DiagnosisReport):Promise<Row>{
  const expected=fingerprint(reference??await referenceFor(data));
  const results={} as Row['results'];
  for(const policy of policies){
    const {result,published,...stats}=await runTrial(data,policy,fault,metric);
    if(metric&&!stats.ledger.some(r=>r.faulted))throw Error('Missing intervention');
    const state:State=!published||!result?'isolated':fingerprint(result)===expected?'matched':
      ['incomparable','uncertain'].includes(businessOutcome(result))?'held':'wrong';
    results[policy]={...stats,state};
  }
  return {sample,fault,...(metric?{metric}:{}),group:groupOf(fault),results};
}

function total(rows:Row[],policy:Policy){
  const sum={matched:0,isolated:0,held:0,wrong:0,calls:0,work:0,scans:0,repairs:0,restarts:0,
    forbidden:0,costViolations:0};
  for(const {results} of rows){
    const value=results[policy];
    sum[value.state]++;
    for(const k of ['calls','work','scans','repairs','restarts','forbidden','costViolations'] as const)sum[k]+=value[k];
  }
  return sum;
}
function summary(rows:Row[]){
  const fields={late:total(rows,'late'),restart:total(rows,'restart'),single:total(rows,'single'),local:total(rows,'local')};
  const both=rows.filter(r=>r.results.local.state==='matched'&&r.results.restart.state==='matched');
  const savedCalls=both.reduce((n,r)=>n+r.results.restart.calls-r.results.local.calls,0);
  const savedWork=both.reduce((n,r)=>n+r.results.restart.work-r.results.local.work,0);
  return {n:rows.length,inputs:new Set(rows.map(r=>r.sample)).size,...fields,matchedPairs:both.length,
    savedCalls,savedWork,fewer:both.filter(r=>r.results.local.calls<r.results.restart.calls).length,
    more:both.filter(r=>r.results.local.calls>r.results.restart.calls).length};
}

export function summarizeTrials(rows:Row[]){
  const seen=new Set<string>();
  for(const row of rows){
    const key=[row.sample,row.fault,row.metric].join('/');
    if(seen.has(key)||row.group!==groupOf(row.fault))throw Error('Duplicate or mislabeled trial');
    seen.add(key);
    for(const method of policies){
      const stat=row.results[method];
      if(stat.calls!==stat.ledger.length||stat.work!==stat.ledger.reduce((sum,r)=>sum+r.cost,0)||
        stat.scans!==stat.ledger.filter(r=>r.path==='scan').length)throw Error('Inconsistent invocation ledger');
    }
  }
  const group=(value:Group)=>summary(rows.filter(r=>r.group===value));
  return {all:summary(rows),controls:group('controls'),recoverable:group('recoverable'),denied:group('denied'),
    byFault:Object.fromEntries(faults.map(f=>[f,summary(rows.filter(r=>r.fault===f))])),
    bySample:[...new Set(rows.map(r=>r.sample))].map(i=>({sample:i,...summary(rows.filter(r=>r.sample===i&&r.group==='recoverable'))}))};
}

export async function runStudy(){
  const samples=await loadStudyInputs();
  const rows:Row[]=[];
  for(const [i,data] of samples.entries()){
    const ref=await referenceFor(data);
    for(const {fault,metric} of await planScenarios(data,ref)){
      rows.push(await compareStrategies(data,i+1,fault,metric,ref));
    }
  }
  return {summary:summarizeTrials(rows),rows};
}
