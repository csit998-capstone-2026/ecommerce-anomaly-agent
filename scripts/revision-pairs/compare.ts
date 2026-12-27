import assert from 'node:assert/strict';
import {digestOf,versionOf} from '../../src/runtime/requests.ts';
import {compareReads,checkScope} from './cases.ts';
import {questions} from './service.ts';

const key=(s:any)=>assert.match(s,/^run-[0-9a-f-]{36}$/);
const wire=(v:unknown)=>JSON.parse(JSON.stringify(v));
export function triple(r:any){
  return [r.outcome,r.outcome==='investigate'?r.verification.initialCause??r.ranking[0].cause:null,
    r.verification.laterCause??null];
}
export function content(r:any){
  const {runId,localEdition,revision,...rest}=r;key(runId);
  if(!revision)return rest;
  const {parentRunId,...history}=revision;key(parentRunId);
  return {...rest,revision:history};
}
function reply(r:any,a:any,server:boolean){
  const {runId,inputVersion,topic,...body}=a;
  assert.deepEqual([runId,inputVersion],server?[r.runId,r.inputVersion]:[undefined,undefined]);
  assert.ok(body.answer.trim()&&body.mode==='local-report'&&Array.isArray(body.referenceIds));
  const allowed=new Set(r.verification.screening?[]:r.context.items.map(x=>x.id));
  assert.ok(body.referenceIds.every(id=>allowed.has(id)));
  if(!topic)return body;
  assert.equal(topic.runId,r.runId);assert.equal(topic.inputVersion,r.inputVersion);
  const {runId:_,...other}=topic;
  return {...body,topic:other};
}
export function verifyUpdate({parent,input,local:f,web:w,patch}:any){
  const child=w.job,prior=parent.report,r=child.report,plan=parent.supplementPlan;
  assert.deepEqual([f.obsolete,f.mismatch,f.paired,f.rejected,f.confirmations],[true,true,true,true,3]);
  assert.deepEqual(f.former,input);assert.deepEqual(f.earlier,prior);
  assert.equal(prior.runId,parent.runId);assert.equal(prior.inputVersion,versionOf(input));
  assert.deepEqual(f.plan,plan);
  compareReads(input,prior,plan);
  checkScope(input,f.source,plan,patch);
  const v=versionOf(f.source),intentVersion=digestOf(['supplement',prior.runId,prior.inputVersion,v,patch]);
  const changes=plan.slots.slice(0,patch.entries.length),binding={parentRunId:prior.runId,parentVersion:prior.inputVersion};
  assert.ok(changes.every((x,i)=>x.metric===patch.entries[i].metric&&x.observedDate===patch.entries[i].observedDate));
  assert.deepEqual(w.preview,{...binding,inputVersion:v,intentVersion,changes});
  assert.deepEqual(f.preview,{ticket:{turn:3,...binding,childVersion:v,intentVersion},
    changes,change:patch,observations:f.source.observations.length});
  const [outcome,cause,later]=triple(prior),changeRatio=prior.salesSummary.changeRatio;
  const missing=plan.total,seq=prior.revision?.sequence??0;
  assert.deepEqual(r.revision,{...binding,sequence:seq+1,previous:{outcome,changeRatio,cause,missing},changes});
  const {localEdition,runId,...file}=f.report;
  assert.equal(localEdition,'single-file-v1');key(runId);
  assert.equal(new Set([runId,prior.runId,r.runId]).size,3);
  assert.equal(child.runId,r.runId);
  assert.deepEqual([child.inputVersion,r.inputVersion],[v,v]);
  assert.notEqual(v,prior.inputVersion);
  assert.deepEqual({...file,runId:r.runId},r);
  compareReads(f.source,r,child.supplementPlan);
  const {phase,duration,delta,...display}=f.view;
  assert.ok(phase==='diagnosed'&&Number.isSafeInteger(duration)&&duration>=0);
  assert.deepEqual(f.reopened,{...display,phase:'archive',duration:null});
  assert.ok(display.revision&&display.fromOffline&&display.runId===runId&&display.inputVersion===v);
  assert.deepEqual([display.outcome,display.lead,display.later],triple(r));
  assert.deepEqual([display.action,display.reads,display.summary],[r.recommendation,r.queriedMetrics,r.salesSummary]);
  const visible=new Set(r.verification.screening?[]:r.context.items.map(x=>x.id));
  assert.deepEqual(display.evidence,wire(r.evidence.filter(e=>visible.has(e.evidenceId)).map(e=>({
    id:e.evidenceId,cause:e.cause,against:e.polarity==='contradicts',text:e.explanation,date:e.eventDay,
    count:e.observationIds.length,drop:e.salesDropDay
  }))));
  assert.deepEqual(delta,{previous:{runId:prior.runId,inputVersion:prior.inputVersion,outcome,lead:cause,later,remaining:missing,
    missing,priorSequence:seq,changeRatio},changes,remaining:child.supplementPlan.total,conflicts:child.supplementPlan.conflictCount});
  assert.deepEqual(f.progress,wire(r.trace.map(({step,kind,metric})=>({step,kind,metric}))));
  assert.equal(f.replies.length,questions.length);assert.equal(w.replies.length,questions.length);
  const replies=w.replies.map(a=>reply(r,a,true));
  assert.deepEqual(f.replies.map(a=>reply(f.report,a,false)),replies);
  const fingerprint=digestOf([content(prior),content(r),plan,patch,child.supplementPlan,replies,f.progress]);
  return {fingerprint,child,input:f.source};
}
