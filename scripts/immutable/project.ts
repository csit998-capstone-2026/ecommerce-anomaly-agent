import {isDeepStrictEqual as equal} from 'node:util';
import {METRIC_UNITS,type DiagnosisCase,type Metric,type Observation} from '../../src/domain/contracts.ts';
import {rankCauses} from '../../src/algorithms/ranking.ts';
import {verifyConclusion,type VerificationOptions} from '../../src/algorithms/verification.ts';

// A bounded counterfactual: only previously accepted measurements may be considered.
// "skip" counts the proven suffix of successful reads, never a new observation.
export function project(scope:DiagnosisCase,seen:Observation[],history:Metric[],requested:Metric,
  remaining:number,options:VerificationOptions={}){
  const keep=(steps:number)=>({skip:0,steps});
  if(!Number.isSafeInteger(remaining)||remaining<1||remaining>10||
      !history.includes(requested)||history.length>12||seen.some(r=>!history.includes(r.metric))||
      history.some(m=>!Object.hasOwn(METRIC_UNITS,m)||history.filter(n=>m===n).length>2))return keep(0);
  const order=history.slice();
  let rows=seen.slice();
  const initial=rankCauses(scope,rows,{diagnosticControls:options.diagnosticControls});
  let verdict=verifyConclusion(scope,rows,initial.evidence,initial.ranking,order,options);
  if(verdict.status!=='needs_data'||verdict.nextQuery?.metric!==requested)return keep(0);
  const gap=verdict.salesGap;
  for(let i=0;i<remaining;i++){
    const m=verdict.nextQuery?.metric;
    if(!m||order.filter(v=>v===m).length!==1)return keep(i);
    // Same ordering as a checked re-read: retain all other metrics, then the current batch.
    // The simulator never calls the adapter or changes the agent's order.
    rows=rows.filter(r=>r.metric!==m).concat(rows.filter(r=>r.metric===m));
    order.push(m);
    const next=rankCauses(scope,rows,{diagnosticControls:options.diagnosticControls});
    if(!equal(initial.ranking,next.ranking)||!equal(initial.evidence,next.evidence))return keep(i+1);
    verdict=verifyConclusion(scope,rows,next.evidence,next.ranking,order,options);
    if(verdict.salesGap!==gap||verdict.timing||verdict.screening||verdict.orderCheck||verdict.timingGap||
        verdict.initialCause||verdict.laterCause)return keep(i+1);
    if(verdict.status==='insufficient')return {skip:i+1,steps:i+1};
    if(verdict.status!=='needs_data')return keep(i+1);
  }
  // The controller itself defers an unresolved needs_data decision when the budget ends.
  return {skip:remaining,steps:remaining};
}
