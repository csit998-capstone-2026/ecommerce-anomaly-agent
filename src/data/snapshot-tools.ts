import { METRIC_UNITS, type Metric, type Observation } from '../domain/contracts.ts';
import type { ReadOnlyDiagnosisTools } from '../agent/diagnose.ts';
import type { ReadRoute } from '../algorithms/read-routing.ts';
import { validateBusinessDataset, type BusinessDataset } from './json-tools.ts';

/** Two access paths over the same immutable local export. No additional business source. */
export function createSnapshotReadTools(data:BusinessDataset,version:string):ReadOnlyDiagnosisTools{
  validateBusinessDataset(data);
  const rows=structuredClone(data.observations);
  const byMetric=new Map<Metric,Observation[]>();
  const {caseId,storeId,skuId}=data.diagnosisCase;
  for(const row of rows){
    if(row.caseId!==caseId||row.storeId!==storeId||row.skuId!==skuId)throw Error('Invalid read scope');
    if(!byMetric.has(row.metric))byMetric.set(row.metric,[]);
    byMetric.get(row.metric)!.push(row);
  }
  const path=(kind:'index'|'scan'):ReadRoute=>({
    id:kind,kind,version:()=>version,
    cost:metric=>1+(kind==='index'?(byMetric.get(metric)?.length??0):rows.length),
    probability:()=>1,
    adapter:{
      sourceSlug:metric=>'snapshot-'+metric,
      sourceActive:()=>true,sourceState:()=>'healthy',
      toolMetrics:()=>Object.keys(METRIC_UNITS) as Metric[],
      queryPolicy:()=>({businessRisk:.05,prerequisiteMet:true}),
      queryMetric(metric,signal){
        signal?.throwIfAborted();
        const selected=kind==='index'?byMetric.get(metric)??[]:rows.filter(r=>r.metric===metric);
        return structuredClone(selected);
      }
    }
  });
  const index=path('index'),scan=path('scan');
  return {...index.adapter,routing:{version,routes:[index,scan],
    budget:metric=>index.cost(metric)+scan.cost(metric)}};
}
