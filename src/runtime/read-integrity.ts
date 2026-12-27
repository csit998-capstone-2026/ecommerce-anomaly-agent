import {isDeepStrictEqual} from 'node:util';
import type {Metric,Observation} from '../domain/contracts.ts';
import type {BusinessDataset} from '../data/json-tools.ts';
import type {ReadOnlyDiagnosisTools} from '../agent/diagnose.ts';

export const createIntegrityTotals=()=>({
  checked:0,verified:0,rejected:0,recovered:0,reordered:0,empty:0,
  reasons:{shape:0,version:0,length:0,member:0,content:0},
});
export const createJobAudit=()=>({...createIntegrityTotals(),unresolved:0});
type Totals=ReturnType<typeof createIntegrityTotals>;
type Reason=keyof Totals['reasons'];

export class BatchMismatch extends Error{
  constructor(){
    super('整批数据与提交版本不一致，未采用本次读取');
    this.name='BatchMismatch';
  }
}

// Reference already passed intake. Check membership and payload before allowing
// the Agent to consume any part of a physical result. The last publication gate
// remains independent. For an external stream without a manifest this cannot be used.
export function checkSnapshotReads(data:BusinessDataset,version:string,tools:ReadOnlyDiagnosisTools,
  totals=createIntegrityTotals(),audit=createJobAudit()){
  const expected=new Map<Metric,Map<string,Observation>>();
  for(const row of data.observations){
    const group=expected.get(row.metric)??new Map<string,Observation>();
    if(group.has(row.observationId))throw Error('Duplicate observation in snapshot');
    group.set(row.observationId,row);
    expected.set(row.metric,group);
  }
  const outstanding=new Set<Metric>();
  const sinks=[totals,audit];

  function reject(metric:Metric,reason:Reason):never{
    outstanding.add(metric);
    audit.unresolved=outstanding.size;
    for(const m of sinks){m.rejected++;m.reasons[reason]++}
    throw new BatchMismatch();
  }

  function validate(metric:Metric,rows:Observation[],pathVersion?:()=>string){
    for(const sink of sinks)sink.checked++;
    let same=false;
    try{
      same=(!tools.routing||tools.routing.version===version)&&(!pathVersion||pathVersion()===version);
    }catch{return reject(metric,'version')}
    if(!same)return reject(metric,'version');
    if(!Array.isArray(rows))return reject(metric,'shape');
    const canonical=expected.get(metric);
    if(rows.length!==(canonical?.size??0))return reject(metric,'length');
    const seen=new Set<string>();
    for(const row of rows){
      const id=row?.observationId;
      const ref=canonical?.get(id);
      if(!ref||seen.has(id)||row.metric!==metric)return reject(metric,'member');
      if(!isDeepStrictEqual(row,ref))return reject(metric,'content');
      seen.add(id);
    }
    // The set is known to be identical. Return a detached, canonical order even
    // if a scanner changed row order or later mutates its original result.
    const input=canonical?Array.from(canonical.values()):[];
    const reordered=input.some((r,i)=>r.observationId!==rows[i].observationId);
    const recovered=outstanding.delete(metric);
    audit.unresolved=outstanding.size;
    for(const m of sinks){
      m.verified++;
      if(reordered)m.reordered++;
      if(recovered)m.recovered++;
      if(!rows.length)m.empty++;
    }
    return structuredClone(input);
  }

  function inspect(adapter:Pick<ReadOnlyDiagnosisTools,'queryMetric'>,pathVersion?:()=>string){
    return (metric:Metric,signal?:AbortSignal)=>{
      const ok=(batch:Observation[])=>{
        signal?.throwIfAborted();
        return validate(metric,batch,pathVersion);
      };
      const failed=():never=>{
        signal?.throwIfAborted();
        // An adapter exception is a failed call, not a malformed received batch.
        throw Error('读取适配器未返回数据，请检查数据源');
      };
      signal?.throwIfAborted();
      let result:ReturnType<ReadOnlyDiagnosisTools['queryMetric']>;
      try{result=adapter.queryMetric(metric,signal)}catch{return failed()}
      if(Array.isArray(result))return ok(result);
      return Promise.resolve(result).then(ok,failed);
    };
  }

  const routes=tools.routing;
  const guarded:ReadOnlyDiagnosisTools={...tools,queryMetric:inspect(tools),
    hasPendingMismatch:()=>outstanding.size>0||tools.hasPendingMismatch?.()===true,
    routing:routes&&{...routes,
    get version(){return routes.version},
    routes:routes.routes.map(r=>({...r,adapter:{...r.adapter,queryMetric:inspect(r.adapter,()=>r.version())}})),
  }};
  return {tools:guarded,audit};
}
