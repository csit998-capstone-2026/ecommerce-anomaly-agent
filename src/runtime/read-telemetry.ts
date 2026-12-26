import {createReadLimits,type ReadLifetime} from './read-lifetime.ts';
import type { ReadOnlyDiagnosisTools } from '../agent/diagnose.ts';
import { METRIC_UNITS,type Metric,type Observation } from '../domain/contracts.ts';

const names=Object.keys(METRIC_UNITS) as Metric[];
const limit=200;
const initial=()=>({active:0,calls:0,rows:0,succeeded:0,aborted:0,errors:0,durations:[] as number[]});
type Bucket=ReturnType<typeof initial>;
type Route='index'|'scan'|'adapter';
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
  function wrap(tool:Pick<ReadOnlyDiagnosisTools,'queryMetric'>,kind:Route,lifetime?:ReadLifetime){
    return (metric:Metric,signal?:AbortSignal)=>{
      const stats=buckets.get(metric);
      if(!stats)throw Error('Unexpected read metric');
      const call=lifetime?.begin(signal);
      const activeSignal=call?.signal??signal;
      stats.calls++;stats.active++;
      routes[Object.hasOwn(routes,kind)?kind:'adapter']++;
      const start=performance.now();
      const close=(result?:Observation[])=>{
        const elapsed=Math.round((performance.now()-start)*1000);
        stats.active--;
        if(activeSignal?.aborted)stats.aborted++;
        else if(!Array.isArray(result))stats.errors++;
        else{stats.succeeded++;stats.rows+=result.length;}
        stats.durations.push(elapsed);
        if(stats.durations.length>limit)stats.durations.shift();
        call?.settle();
      };
      let response:Observation[]|Promise<Observation[]>;
      try{response=tool.queryMetric(metric,activeSignal);}
      catch(error){close();throw error;}
      if(Array.isArray(response)){close(response);return response;}
      return Promise.resolve(response).then(rows=>{close(rows);return rows;},error=>{close();throw error;});
    };
  }
  return {
    open:limits.open,
    observe(tools:ReadOnlyDiagnosisTools,lifetime?:ReadLifetime):ReadOnlyDiagnosisTools{
      const routing=tools.routing;
      return {...tools,queryMetric:wrap(tools,'adapter',lifetime),routing:routing&&{...routing,get version(){return routing.version},
        routes:routing.routes.map(route=>({...route,adapter:{...route.adapter,queryMetric:wrap(route.adapter,route.kind,lifetime)}}))}};
    },
    snapshot(){
      const metrics=Object.fromEntries([...buckets].map(([name,bucket])=>[name,summary(bucket)])) as
        Record<Metric,ReturnType<typeof summary>>;
      const sum=(key:'active'|'calls')=>names.reduce((n,name)=>n+metrics[name][key],0);
      return {unit:'us',window:limit,physical:limits.snapshot(),active:sum('active'),calls:sum('calls'),routes:{...routes},metrics};
    },
  };
}
