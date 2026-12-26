import type { DiagnosisReport } from '../agent/diagnose.ts';
import type { Metric } from '../domain/contracts.ts';

export type BusinessOutcome='normal'|'incomparable'|'joint'|'investigate'|'uncertain';
/** Job completion and a defensible diagnosis answer different questions. */
export function businessOutcome(report:DiagnosisReport):BusinessOutcome{
  const verdict=report.verification;
  if(report.salesSummary.gap||report.salesSummary.changeRatio===null)return 'incomparable';
  if(verdict.screening?.outcome==='normal')return 'normal';
  if(verdict.timing?.outcome==='joint')return 'joint';
  return verdict.status==='supported'?'investigate':'uncertain';
}

type WindowStats={coverageRatio:number;usableRatio?:number;validDays:number;totalDays:number};
type Summary={metric:Metric;baseline:WindowStats;anomaly:WindowStats;stale:number;missing:number;error:number};
type Issue={metric:Metric;code:'conflict'|'missing'|'stale'|'partial'|'error';window?:'baseline'|'anomaly'};

/** Only counts inform preflight. It never selects a cause or reads the price level. */
export function importReadiness(summaries:Summary[],conflicts:Record<Metric,number>){
  const issues:Issue[]=[];
  let level:'incomparable'|'limited'|'review'|'ready'='ready';
  for(const row of summaries){
    const {metric,baseline,anomaly}=row;
    const weak=(baseline.usableRatio??baseline.coverageRatio)<.5||(anomaly.usableRatio??anomaly.coverageRatio)<.5;
    if(conflicts[metric]>0)issues.push({metric,code:'conflict'});
    if(row.stale>0)issues.push({metric,code:'stale'});
    if(row.error>0)issues.push({metric,code:'error'});
    for(const window of ['baseline','anomaly'] as const){
      const c=row[window].usableRatio??row[window].coverageRatio;
      if(c<1)issues.push({metric,code:c<.5?'missing':'partial',window});
    }
    if(weak||conflicts[metric]>0){
      if(metric==='units_sold')level='incomparable';
      else if(level!=='incomparable')level='limited';
    }
  }
  if(issues.length&&level==='ready')level='review';
  return {level,issues};
}
