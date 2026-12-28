import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import type {DiagnosisReport} from '../../src/agent/diagnose.ts';
import type {Metric} from '../../src/domain/contracts.ts';
import {classify} from '../market/methods.ts';
import {names} from '../market/judge.ts';
import type {Read,Condition,Phase} from './plan.ts';

export const prompts=['主要证据有哪些？','有没有反对证据？','访客减少和支付转化下降，分别有哪些依据？'];
export const digest=(v:unknown)=>hash('sha256',JSON.stringify(v));
type Report=DiagnosisReport & {runId:string;inputVersion:string;outcome:string};
type Reply={mode:string;answer:string;runId:string;inputVersion:string;referenceIds:string[]};
const short=new Map<Metric,string>(Object.entries(names).map(([k,v])=>[v,k]));

export function checkAnswers(report:Report,replies:Reply[]){
  const {runId,inputVersion,diagnosisCase:c}=report;
  const visible=new Set(report.context.items.map(x=>x.id)),facts=new Map(report.evidence.map(e=>[e.evidenceId,e]));
  const raw=new Map(report.observations.map(o=>[o.observationId,o]));
  assert.equal(raw.size,report.observations.length);
  assert.equal(facts.size,report.evidence.length);
  assert.equal(replies.length,prompts.length);
  let joint=false;
  const counts=replies.map((r,i)=>{
    assert.equal(r.runId,runId);assert.equal(r.inputVersion,inputVersion);
    assert.equal(r.mode,'local-report');assert.ok(r.answer?.trim());
    assert.ok(Array.isArray(r.referenceIds));assert.equal(new Set(r.referenceIds).size,r.referenceIds.length);
    const directions=new Set<string>();
    for(const id of r.referenceIds){
      const fact=facts.get(id);
      assert.ok(fact&&visible.has(id)&&fact.caseId===c.caseId);
      if(i===1)assert.equal(fact.polarity,'contradicts');
      if(i===2)assert.ok(['traffic_decline','conversion_decline'].includes(fact.cause));
      directions.add(fact.cause);
      assert.ok(fact.observationIds.length>0);
      for(const key of fact.observationIds){
        const o=raw.get(key);
        assert.ok(o&&o.storeId===c.storeId&&o.skuId===c.skuId&&o.caseId===c.caseId);
        assert.ok([c.baselineWindow,c.anomalyWindow].some(w=>w.start<=o.observedDate&&o.observedDate<=w.end));
      }
    }
    if(i===2)joint=directions.size===2;
    return r.referenceIds.length;
  });
  return {counts,joint,hash:digest(replies.map(r=>[r.answer,r.referenceIds]))};
}

export const blank=()=>({tasks:0,completed:0,failed:0,reads:0,blocked:0,repairs:0,index:0,scan:0,rejected:0,recovered:0});
export type Totals=ReturnType<typeof blank>;
export function checkLedger(ops:any,want:Totals){
  const {counts:c,adapters:a,receipts,integrity:i}=ops;
  assert.equal(c.cancelled,0);assert.equal(c.replayed,want.tasks);assert.equal(receipts.found,want.tasks);
  assert.equal(a.active,0);assert.equal(a.calls,want.reads);assert.equal(a.routes.adapter,0);
  assert.equal(i.checked,want.reads);assert.equal(i.verified,want.reads-want.rejected);
  assert.equal(i.reasons.length,want.rejected);
  assert.deepEqual({tasks:c.accepted,completed:c.completed,failed:c.failed,reads:c.reads,blocked:c.blocked,repairs:c.repairs,
    index:a.routes.index,scan:a.routes.scan,rejected:i.rejected,recovered:i.recovered},want);
}

export function auditCalls(c:Condition,phase:Phase,run:any,events:Read[]){
  const {progress:p,integrity:i}=run;
  const rejected=events.filter(e=>e.damaged).map(e=>e.metric);
  const wanted=phase==='retry'||c.mode==='approval'?[]:c.focus;
  assert.deepEqual(rejected,wanted);
  assert.equal(i.rejected,rejected.length);assert.equal(i.checked,events.length);
  assert.equal(i.verified+i.rejected,i.checked);
  const recovered=events.filter(e=>e.path==='scan'&&rejected.includes(e.metric)).length;
  assert.equal(i.recovered,recovered);
  assert.equal(i.unresolved,rejected.length-recovered);
  const stop=phase==='first'||['exhausted','blocked'].includes(c.mode);
  assert.equal(run.status,stop?'failed':'completed');
  if(stop){assert.equal(run.failureCode,'inconsistent');assert.ok(i.unresolved>0)}
  else assert.equal(i.unresolved,0);
  const gate=['approval','blocked'].includes(c.mode);
  assert.equal(p.blocked,gate?1:0);
  const trail=run.readTrail;
  assert.deepEqual(trail,{entries:trail.entries,omitted:0});
  assert.equal(trail.entries.length,events.length+p.blocked);
  let observed=0,holds=0;
  for(const [k,attempt] of trail.entries.entries()){
    const n=k+1;
    if(attempt.route===null){
      assert.deepEqual(attempt,{n,metric:c.focus[0],route:null,state:'approval',us:null});
      holds++;
    }else{
      const e=events[observed++];
      assert.ok(e);
      assert.ok(Number.isSafeInteger(attempt.us)&&attempt.us>=0);
      assert.deepEqual(attempt,{n,metric:e.metric,route:e.path,state:e.damaged?'mismatch':'verified',us:attempt.us});
    }
  }
  assert.equal(holds,p.blocked);
  assert.equal(observed,events.length);
  assert.equal(p.repairs,phase==='local'&&wanted.length?1:0);
  const index=events.filter(e=>e.path==='index').length,scan=events.length-index;
  const costs=new Map<Metric,number>(),routes=new Set<string>();
  for(const e of events){
    assert.equal(e.cost,e.path==='scan'?169:29);
    assert.ok(!routes.has(e.path+e.metric));
    routes.add(e.path+e.metric);
    const total=(costs.get(e.metric)??0)+e.cost;
    assert.ok(total<=198);costs.set(e.metric,total);
    if(c.mode==='scan')assert.equal(e.path,'scan');
    if(c.mode==='approval')assert.ok(!c.focus.includes(e.metric));
    if(c.mode==='blocked')assert.ok(e.path!=='scan'||!c.focus.includes(e.metric));
  }
  assert.equal(p.reads,events.length);
  const compact=events.map(e=>(e.path==='index'?'i':'s')+short.get(e.metric)+(e.damaged?'!':'')).join(' ');
  const totals:Totals={tasks:1,completed:stop?0:1,failed:stop?1:0,reads:p.reads,blocked:p.blocked,repairs:p.repairs,
    rejected:rejected.length,recovered,index,scan};
  return {...totals,status:run.status,work:events.reduce((s,e)=>s+e.cost,0),path:compact};
}

export function auditReport(report:Report,replies:Reply[],events:Read[],budget:number,count:(text:string)=>number){
  assert.equal(report.contextBudgetTokens,budget);assert.equal(report.tokenAccounting,'provided-counter');
  const cost=report.context.items.reduce((s,x)=>{
    assert.equal(count(x.text),x.estimatedTokens);return s+x.estimatedTokens;
  },0);
  assert.equal(cost,report.context.estimatedTokens);assert.ok(cost<=budget);
  const calls=report.trace.filter(e=>e.kind==='tool_decision'&&e.decision==='execute');
  assert.deepEqual(calls.map(e=>[e.metric,e.route?.kind,e.route?.cost]),
    events.map(e=>[e.metric,e.path,e.cost]));
  const intact=events.filter(e=>!e.damaged).map(e=>e.metric).sort();
  assert.deepEqual(report.queriedMetrics.toSorted(),intact);
  const {decision}=classify(report.verification,report.ranking,report.queriedMetrics);
  const rows=report.observations.toSorted((a,b)=>a.observationId.localeCompare(b.observationId));
  const business=digest([report.diagnosisCase,report.outcome,rows,report.salesSummary,report.ranking,
    report.verification,report.evidence,report.recommendation]);
  const answers=checkAnswers(report,replies);
  if(!budget)assert.ok(answers.counts.every(n=>!n));
  const order=report.queriedMetrics.map(x=>short.get(x));
  assert.deepEqual(order.slice(0,2).sort(),['u','v']);
  return {business,decision,accepted:['u','v',...order.slice(2)].join(''),tokens:cost,
    context:digest(report.context),answers:answers.hash,citations:answers.counts,joint:answers.joint};
}
