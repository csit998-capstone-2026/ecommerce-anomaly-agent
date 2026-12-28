import {isDeepStrictEqual as equal} from 'node:util';
import type {RunStoreOptions} from '../../src/server.ts';
import {diagnoseWithTools,recommendation,type AgentTraceEvent,type ReadOnlyDiagnosisTools} from '../../src/agent/diagnose.ts';
import type {Metric,Observation} from '../../src/domain/contracts.ts';
import {createSnapshotReadTools} from '../../src/data/snapshot-tools.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import {project} from './project.ts';

export const modes=['existing','first','last','project'] as const;
export type Mode=typeof modes[number];
export type Audit={halted:Metric|null;steps:number;saved:number;checks:number};
const label:Record<Metric,string>={units_sold:'销量',visitors:'访客',paid_orders:'支付订单',
  stock_on_hand:'库存',price:'价格',promotion_active:'促销'};
const precondition='Tool prerequisite has not been satisfied';

// Only this factory can pair a snapshot with a controller. No flag in a CSV or JSON file
// establishes immutability. The read gate and the server's independent publication check remain active.
export function fixedReview(mode:Mode,log?:(entry:Audit)=>void){
  if(!modes.includes(mode))throw Error('Unknown review mode');
  type Source=NonNullable<ReadOnlyDiagnosisTools['routing']>;
  const bound=new WeakMap<Source['budget'],{version:string;valid:(tools:ReadOnlyDiagnosisTools)=>boolean}>();
  const snapshotProvider:NonNullable<RunStoreOptions['snapshotProvider']>=(data,version)=>{
    if(version!==versionOf(data))throw Error('Expected a verified input version');
    const tools=createSnapshotReadTools(data,version);
    const routing=tools.routing!;
    const gate=(a:ReadOnlyDiagnosisTools)=>[a.sourceState,a.sourceActive,a.sourceSlug,a.queryPolicy,a.toolMetrics];
    const fingerprint=(a:ReadOnlyDiagnosisTools)=>[...gate(a),...(a.routing?.routes??[]).flatMap(
      r=>[r.id,r.kind,r.version,r.cost,r.probability,...gate(r.adapter)])];
    const original=fingerprint(tools);
    bound.set(routing.budget,{version,valid:a=>equal(original,fingerprint(a))});
    return tools;
  };
  const diagnose:typeof diagnoseWithTools=async(scope,tools,options={})=>{
    const routing=tools.routing;
    const audit:Audit={halted:null,steps:0,saved:0,checks:0};
    const key=routing&&bound.get(routing.budget);
    if(routing)bound.delete(routing.budget);
    const healthy=()=>key&&routing&&key.version===routing.version&&key.valid(tools)&&
      routing.routes.every(p=>p.version()===key.version)&&tools.hasPendingMismatch?.()!==true;
    if(mode==='existing'||!key||!routing||!healthy()){
      const r=await diagnoseWithTools(scope,tools,options);
      log?.({...audit});return r;
    }

    const pending=new Map<Metric,Observation[]>(),history:Metric[]=[];
    let rows:Observation[]=[];
    let eligible=true,armed:Metric|undefined,saved=0;
    const max=options.maxFollowUpQueries??4;
    let reason='';
    function note(event:AgentTraceEvent){
      const metric=event.metric;
      if(event.kind==='repair'||(event.kind==='tool_decision'&&event.decision!=='execute'))eligible=false;
      if(event.kind==='tool_result'&&metric){
        const batch=pending.get(metric);
        if(!batch){eligible=false;return}
        pending.delete(metric);
        rows=rows.filter(r=>r.metric!==metric).concat(batch);
        history.push(metric);
      }
      if(event.kind!=='verify')return;
      armed=undefined;saved=0;
      if(!eligible||!metric||!history.includes(metric)||pending.size||!healthy()||
         history[0]!=='units_sold'||history[1]!=='visitors')return;
      const remaining=max-(history.length-2);
      if(remaining<1)return;
      audit.checks++;
      if(mode==='project'){
        const outcome=project(scope,rows,history,metric,remaining,options);
        audit.steps+=outcome.steps;saved=outcome.skip;
        if(!saved)return;
      }else if(mode==='last'&&remaining!==1)return;
      armed=metric;
    }

    const wrapped:ReadOnlyDiagnosisTools={
      ...tools,
      queryPolicy(m){
        const old=tools.queryPolicy!(m);
        if(!eligible||armed!==m||!healthy()||!old?.prerequisiteMet||old.businessRisk!==.05)return old;
        return {...old,prerequisiteMet:false};
      },
      routing:{...routing,get version(){return routing.version},
        routes:routing.routes.map(route=>({...route,adapter:{...route.adapter,queryMetric(m,s){
          const capture=(raw:Observation[])=>{
            pending.set(m,raw);return raw;
          };
          const batch=route.adapter.queryMetric(m,s);
          return Array.isArray(batch)?capture(batch):batch.then(capture);
        }}}))},
    };
    const onTrace=(event:AgentTraceEvent)=>{
      if(armed&&event.kind==='tool_decision'&&event.metric===armed&&event.decision==='block'&&
          event.detail.endsWith(precondition)&&eligible&&healthy()){
        audit.halted=armed;audit.saved=saved;
        reason=mode==='project'
          ?'同一版本的报表中，再查'+label[armed]+'不会补充新证据，已停止重复读取。请核对原始来源。'
          :'对照实验停止了同一版本的'+label[armed]+'复查，请核对原始来源。';
        event.detail=reason;
      }
      note(event);
      options.onTrace?.(event);
    };
    const report=await diagnoseWithTools(scope,wrapped,{...options,onTrace});
    if(audit.halted){
      if(report.verification.status!=='insufficient'||!report.verification.reason.includes(precondition))
        throw Error('Unexpected terminal state on a stopped recheck');
      report.verification={...report.verification,reason};
      report.recommendation=recommendation(report.verification,report.ranking);
    }
    log?.({...audit});
    return report;
  };
  return {snapshotProvider,diagnose};
}
