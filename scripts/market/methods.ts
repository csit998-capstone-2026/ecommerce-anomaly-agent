import assert from 'node:assert/strict';
import type {Metric,Verification,RankedHypothesis} from '../../src/domain/contracts.ts';
import type {BusinessDataset} from '../../src/data/json-tools.ts';
import {acceptBusinessInput} from '../../src/runtime/intake.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import {createSnapshotReadTools} from '../../src/data/snapshot-tools.ts';
import {diagnoseWithTools,type AgentOptions} from '../../src/agent/diagnose.ts';
import {rankCauses} from '../../src/algorithms/ranking.ts';
import {verifyConclusion} from '../../src/algorithms/verification.ts';
import type {Costs} from './generate.ts';
import {baseMethods,names,type Base,type Raw,type Cell} from './judge.ts';
import {directionReview} from './robust.ts';

const metrics=Object.values(names);
const codes=new Map<Metric,string>(Object.entries(names).map(([key,v])=>[v,key]));
const control={availability:true,weekday:true,phase:true,accounting:true,adaptive:false,timeline:false};
const options:Record<Exclude<Base,'allOld'|'allTimeline'>,AgentOptions>={
  prior:{diagnosticControls:control},
  adaptive2:{maxFollowUpQueries:2,queryOrder:'adaptive'},
  eligible2:{maxFollowUpQueries:2,queryOrder:'eligible-fixed'},
  cheap2:{maxFollowUpQueries:2,queryOrder:'cheap'},
  adaptive4:{maxFollowUpQueries:4,queryOrder:'adaptive'},
  eligible4:{maxFollowUpQueries:4,queryOrder:'eligible-fixed'},
  cheap4:{maxFollowUpQueries:4,queryOrder:'cheap'},
};
export function classify(check:Verification,order:RankedHypothesis[],queries:Metric[]):Cell{
  const decision=check.status==='supported'?order[0]!.cause:check.screening?.outcome==='normal'?'normal':'defer';
  return {decision,reads:queries.map(k=>codes.get(k)).join(''),score:order[0]?.score??0};
}

export async function runMethods(raw:BusinessDataset,quotes:Costs){
  const data=acceptBusinessInput(raw);
  const id=versionOf(data);
  const d=data.diagnosisCase;
  const cells={} as Raw['cells'];
  let stability:Raw['stability']=null;
  for(const name of baseMethods){
    if(name==='allOld'||name==='allTimeline'){
      const controls={diagnosticControls:{...control,timeline:name==='allTimeline'}};
      const {ranking,evidence}=rankCauses(d,data.observations,controls);
      const check=verifyConclusion(d,data.observations,evidence,ranking,metrics,controls);
      cells[name]=classify(check,ranking,metrics);
      continue;
    }
    const cfg=options[name];
    const tools=createSnapshotReadTools(data,id);
    const report=await diagnoseWithTools(d,tools,{...cfg,metricCosts:{...quotes},synthetic:true,provenance:data.provenance});
    const calls=report.trace.filter(x=>x.kind==='tool_decision'&&x.decision==='execute').map(x=>x.metric!);
    assert.deepEqual(calls,report.queriedMetrics);
    assert.ok(calls.length<=2+(cfg.maxFollowUpQueries??4));
    assert.ok(report.observations.every(e=>calls.includes(e.metric)&&e.caseId===d.caseId));
    const cell=classify(report.verification,report.ranking,calls);
    cells[name]=cell;
    if(name==='adaptive4')stability=directionReview(d,report.observations,cell.decision);
  }
  assert.equal(versionOf(data),id);
  return {cells,stability};
}
