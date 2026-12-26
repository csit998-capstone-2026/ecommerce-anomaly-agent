import type { ReadOnlyDiagnosisTools } from '../src/agent/diagnose.ts';
import type { Metric } from '../src/domain/contracts.ts';

/** Instrument the actual handoff, whether direct, indexed or fallback. */
export function beforeRead(tools:ReadOnlyDiagnosisTools,hook:(m:Metric,s?:AbortSignal)=>void|Promise<void>) {
  const wrap=(adapter:ReadOnlyDiagnosisTools)=>async (metric:Metric,signal?:AbortSignal)=>{
    await hook(metric,signal);
    return adapter.queryMetric(metric,signal);
  };
  const routing=tools.routing;
  return {...tools,queryMetric:wrap(tools),routing:routing&&{...routing,
    routes:routing.routes.map(r=>({...r,adapter:{...r.adapter,queryMetric:wrap(r.adapter)}}))}};
}
