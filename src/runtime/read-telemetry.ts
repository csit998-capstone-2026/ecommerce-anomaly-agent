import {BatchMismatch} from './read-integrity.ts';
import {createReadLimits,type ReadLifetime} from './read-lifetime.ts';
import type { ReadOnlyDiagnosisTools } from '../agent/diagnose.ts';
import { METRIC_UNITS,type Metric,type Observation } from '../domain/contracts.ts';

const names=Object.keys(METRIC_UNITS) as Metric[];
const limit=200;
const initial=()=>({active:0,calls:0,rows:0,succeeded:0,aborted:0,errors:0,durations:[] as number[]});
type Bucket=ReturnType<typeof initial>;
type Route='index'|'scan'|'adapter';
type ReadEnd='verified'|'aborted'|'error'|'mismatch';
type Event={n:number;metric:Metric;route:Route|null;us:number|null;
  state:ReadEnd|'running'|'blocked'|'approval'|'unfinished'};
const routeName=(kind:Route):Route=>kind==='index'||kind==='scan'?kind:'adapter';

/** A bounded task-local projection. Never store upstream names, rows or exception text.
 * Late provider returns still contribute to live counters, not this terminal view. */
export function createReadTrail(){
  const entries:Event[]=[];
  let closed=false,omitted=0;
  function add(metric:Metric,route:Route|null,state:Event['state']){
    if(closed||!Object.hasOwn(METRIC_UNITS,metric))return;
    if(entries.length>=32){omitted++;return}
    const item:Event={n:entries.length+1,metric,route,state,us:null};
    entries.push(item);
    return item;
  }
  return {
    begin(metric:Metric,route:Route){
      const entry=add(metric,routeName(route),'running');
      return (state:ReadEnd,us:number)=>{
        if(!closed&&entry?.state==='running'){entry.state=state;entry.us=us}
      };
    },
    hold(metric:Metric,decision:'block'|'request_approval'){
      add(metric,null,decision==='request_approval'?'approval':'blocked');
    },
    close(){
      closed=true;
      for(const e of entries)if(e.state==='running')e.state='unfinished';
    },
    snapshot(){return {omitted,entries:entries.map(e=>({...e}))}},
  };
}
type ReadTrail=ReturnType<typeof createReadTrail>;
function summary(bucket:Bucket){
  const {durations,...counts}=bucket;
  const values=durations.toSorted((a,b)=>a-b);
  const p=(ratio:number)=>values[Math.ceil(values.length*ratio)-1]??null;
  return {...counts,duration:{samples:values.length,p50:p(.5),p95:p(.95)}};
}

/** Measure the installed read path including the batch check, before downstream diagnosis. Never export payloads,
 * diagnostic IDs, arbitrary route IDs, exception strings or business values. */
export function createReadTelemetry(){
  const buckets=new Map<Metric,Bucket>(names.map(key=>[key,initial()]));
  const routes={index:0,scan:0,adapter:0};
  const limits=createReadLimits();
  function wrap(tool:Pick<ReadOnlyDiagnosisTools,'queryMetric'>,kind:Route,lifetime?:ReadLifetime,trail?:ReadTrail){
    return (metric:Metric,signal?:AbortSignal)=>{
      const stats=buckets.get(metric);
      if(!stats)throw Error('Unexpected read metric');
      const call=lifetime?.begin(signal);
      const activeSignal=call?.signal??signal;
      stats.calls++;stats.active++;
      routes[routeName(kind)]++;
      const record=trail?.begin(metric,kind);
      const start=performance.now();
      const close=(result?:Observation[],error?:unknown)=>{
        const elapsed=Math.round((performance.now()-start)*1000);
        stats.active--;
        if(activeSignal?.aborted)stats.aborted++;
        else if(!Array.isArray(result))stats.errors++;
        else{stats.succeeded++;stats.rows+=result.length;}
        record?.(activeSignal?.aborted?'aborted':error instanceof BatchMismatch?'mismatch':
          Array.isArray(result)?'verified':'error',elapsed);
        stats.durations.push(elapsed);
        if(stats.durations.length>limit)stats.durations.shift();
        call?.settle();
      };
      let response:Observation[]|Promise<Observation[]>;
      try{response=tool.queryMetric(metric,activeSignal);}
      catch(error){close(undefined,error);throw error;}
      if(Array.isArray(response)){close(response);return response;}
      return Promise.resolve(response).then(rows=>{close(rows);return rows;},error=>{close(undefined,error);throw error;});
    };
  }
  return {
    open:limits.open,
    observe(tools:ReadOnlyDiagnosisTools,lifetime?:ReadLifetime,trail?:ReadTrail):ReadOnlyDiagnosisTools{
      const routing=tools.routing;
      return {...tools,queryMetric:wrap(tools,'adapter',lifetime,trail),routing:routing&&{...routing,get version(){return routing.version},
        routes:routing.routes.map(route=>({...route,adapter:{...route.adapter,queryMetric:wrap(route.adapter,route.kind,lifetime,trail)}}))}};
    },
    snapshot(){
      const metrics=Object.fromEntries([...buckets].map(([name,bucket])=>[name,summary(bucket)])) as
        Record<Metric,ReturnType<typeof summary>>;
      const sum=(key:'active'|'calls')=>names.reduce((n,name)=>n+metrics[name][key],0);
      return {unit:'us',window:limit,physical:limits.snapshot(),active:sum('active'),calls:sum('calls'),routes:{...routes},metrics};
    },
  };
}
