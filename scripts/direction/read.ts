import assert from 'node:assert/strict';
import type {Metric,Observation} from '../../src/domain/contracts.ts';
import {validateObservation} from '../../src/domain/validation.ts';
import {createReadPlanner} from '../../src/algorithms/read-routing.ts';
import {rankCauses} from '../../src/algorithms/ranking.ts';
import {verifyConclusion} from '../../src/algorithms/verification.ts';
import {diagnoseWithTools,type DiagnosisReport,type ReadOnlyDiagnosisTools} from '../../src/agent/diagnose.ts';
import type {BusinessDataset} from '../../src/data/json-tools.ts';
import {createSnapshotReadTools} from '../../src/data/snapshot-tools.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import {acceptBusinessInput} from '../../src/runtime/intake.ts';
import {reviewDirection} from './signal.js';
import type {Choice,Costs} from './generate.ts';

export type Initial=Pick<DiagnosisReport,'diagnosisCase'|'ranking'|'verification'|'observations'|'queriedMetrics'>;
const names:Record<Metric,string>={units_sold:'u',visitors:'v',paid_orders:'o',stock_on_hand:'s',price:'p',promotion_active:'m'};
const order:Metric[]=['units_sold','visitors','paid_orders','stock_on_hand','price','promotion_active'];

// One optional, separately priced read. Both policies share this observed
// response where their histories, input and requested metric are identical.
export async function addOrders(initial:Initial,tools:ReadOnlyDiagnosisTools,version:string,allowed:ReadonlySet<Metric>){
  const prior=(state:string,calls=0)=>({state,calls,report:initial});
  if(initial.queriedMetrics.length>=6||!reviewDirection(initial).canAsk)return prior('unneeded');
  if(!tools.routing||version!==tools.routing.version)return prior('version');
  const {diagnosisCase:scope}=initial;
  let sent=0;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),8000);
  try{
    const read=createReadPlanner(tools,allowed);
    const selected=read({caseId:scope.caseId,metric:'paid_orders',toolName:'get_sku_orders'},false);
    if(selected.decision.action!=='execute')return prior(selected.decision.action);
    const signal=controller.signal;
    sent=1;
    const result=selected.adapter!.queryMetric('paid_orders',signal);
    const rows=await Promise.race([result,new Promise<never>((_,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    })]);
    selected.validateReturn?.();
    if(!Array.isArray(rows)||tools.routing.version!==version||
      !tools.routing.routes.some(r=>r.adapter===selected.adapter&&r.version()===version))return prior('unverified',1);
    const used=new Set(initial.observations.map(x=>x.observationId));
    const keys=new Set<string>();
    for(const row of rows){
      validateObservation(scope,row);
      const key=JSON.stringify([row.observedDate,row.source]);
      if(row.metric!=='paid_orders'||used.has(row.observationId)||keys.has(key))return prior('unverified',1);
      used.add(row.observationId);keys.add(key);
    }
    selected.accept?.();
    const report:Initial={...initial,queriedMetrics:[...initial.queriedMetrics,'paid_orders'],
      observations:initial.observations.concat(rows)};
    return {state:'read',calls:1,report};
  }catch{return prior('unverified',sent)}
  finally{clearTimeout(timeout)}
}

export type Signals={tag:string;orders:string;joint:boolean;late:boolean;dualVotes:number;stockVotes:number;
  ask:boolean;possible:boolean};
export type Cell={reads:string;score:number;decision:Choice;signals:Signals};
export type Pair={id:string;full:Cell;adaptive:Cell;extra?:Cell};
export function compress(report:Initial):Cell{
  const {verification,ranking}=report,q=reviewDirection(report);
  const decision=verification.status==='supported'?ranking[0]!.cause:
    verification.screening?.outcome==='normal'?'normal':'defer';
  return {decision,reads:report.queriedMetrics.map(m=>names[m]).join(''),score:ranking[0]?.score??0,
    signals:{tag:q.status,orders:q.orders??'none',joint:q.full?.joint??false,late:q.full?.late??false,
      dualVotes:q.votes?.joint??0,stockVotes:q.votes?.late??0,ask:q.askOrders??false,possible:q.canAsk??false}};
}
export async function runPair(input:BusinessDataset,costs:Costs):Promise<Pair>{
  const data=acceptBusinessInput(input),d=data.diagnosisCase;
  const version=versionOf(data),tools=createSnapshotReadTools(data,version);
  const {ranking,evidence}=rankCauses(d,data.observations);
  const verification=verifyConclusion(d,data.observations,evidence,ranking,order);
  const full=compress({diagnosisCase:d,observations:data.observations,queriedMetrics:order,verification,ranking});
  const report=await diagnoseWithTools(d,tools,{synthetic:true,provenance:data.provenance,
    maxFollowUpQueries:4,queryOrder:'adaptive',metricCosts:{...costs}});
  const called=report.trace.filter(x=>x.kind==='tool_decision'&&x.decision==='execute').map(x=>x.metric!);
  assert.deepEqual(called,report.queriedMetrics);
  assert.ok(called.length<=6&&report.observations.every((r:Observation)=>called.includes(r.metric)));
  const adaptive=compress(report),pair:Pair={id:d.caseId,full,adaptive};
  if(adaptive.signals.possible&&called.length<6){
    const more=await addOrders(report,tools,version,new Set(['paid_orders']));
    assert.equal(more.state,'read');assert.equal(more.calls,1);
    pair.extra=compress(more.report);
    assert.equal(pair.extra.reads,adaptive.reads+'o');
  }
  assert.equal(version,versionOf(data));
  return pair;
}
