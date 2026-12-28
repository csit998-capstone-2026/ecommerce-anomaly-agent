import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {nextStatus,command,sourceOf,day,Problem} from '../scripts/followup/model.ts';

const key=randomUUID(),id=randomUUID(),runId='run-'+randomUUID(),inputVersion='a'.repeat(64);
const form={owner:' 小黎 ',note:' 查看访客渠道\r\n核对差异 ',due:'2028-02-29'};
const ref={runId,inputVersion};
const fails=(code:string)=>(e:any)=>e instanceof Problem&&e.code===code;

test('F02: a report reference binds the task, result, source scope and server-side decision',()=>{
  const diagnosisCase={storeId:'S1',skuId:'K1',caseId:'C1',baselineWindow:{start:'2026-02-01',end:'2026-02-07'},
    anomalyWindow:{start:'2026-02-08',end:'2026-02-14'}};
  const report={...ref,diagnosisCase,synthetic:true,salesSummary:{changeRatio:-.6},ranking:[{cause:'stockout'}],
    outcome:'investigate',observations:[{raw:'never-copy'}],trace:['sensitive']};
  const r:any={...ref,storeId:'S1',skuId:'K1',caseId:'C1',status:'completed',report};
  const source=sourceOf(r,ref);
  assert.equal(source.cause,'stockout');assert.equal(source.changeRatio,-.6);
  assert.ok(!/never-copy|sensitive|trace|ranking|observations/.test(JSON.stringify(source)));
  for(const outcome of ['normal','incomparable','uncertain','joint']){
    const view=sourceOf({...r,report:{...report,outcome}},ref);
    assert.equal(view.cause,null);
    assert.equal(view.changeRatio,outcome==='incomparable'?null:-.6);
  }
  assert.throws(()=>sourceOf(null,ref),fails('RUN_GONE'));
  assert.throws(()=>sourceOf({...r,status:'queued'},ref),fails('RUN_PENDING'));
  assert.throws(()=>sourceOf({...r,successorRunId:'run-'+randomUUID()},ref),fails('SUPERSEDED'));
  for(const diff of [{runId:'run-'+randomUUID()},{inputVersion:'b'.repeat(64)},{skuId:'K2'},
    {report:{...report,inputVersion:'d'.repeat(64)}}]){
    assert.throws(()=>sourceOf({...r,...diff},ref),fails('SOURCE_MISMATCH'));
  }
});
test('F03: actionable text, exact schemas, dates and preconditions',()=>{
  const request={...ref,...form};
  const a=command(request,key,null);
  assert.equal(a.owner,'小黎');assert.equal(a.note,'查看访客渠道\n核对差异');assert.equal(a.action,'create');
  assert.equal(a.key.length,64);assert.notEqual(a.key,key);
  assert.equal(a.due,form.due);
  for(const bad of ['2027-02-29','2026-02-29','2028-02-30','2024-18-01','0000-01-01','2028-2-01','20281212',123]){
    assert.equal(day(bad),false);
    assert.throws(()=>command({...request,due:bad},key,null),fails('INVALID_FORM'));
  }
  for(const fields of [{owner:'a\nb'},{owner:''},{note:'  '},{note:'a\0b'},{note:'\ud800'},{note:'\u202e'},{owner:'字'.repeat(33)},
    {note:'😀'.repeat(501)},{note:{}},{status:'working'},{outcome:'normal'},{action:'create'},{owner:undefined},{runId:id}]){
    assert.throws(()=>command({...request,...fields},key,null),fails('INVALID_FORM'));
  }
  assert.throws(()=>command(request,undefined,null),fails('KEY_REQUIRED'));
  assert.throws(()=>command(request,'abc',null),fails('INVALID_KEY'));
  assert.throws(()=>command(request,key,null,'"2"'),fails('INVALID_VERSION'));
  const change={...form,action:'note'};
  assert.throws(()=>command(change,key,id),fails('VERSION_REQUIRED'));
  for(const invalid of ['*','1','"01"','"0"','W/"3"','"1","2"', '"9007199254740992"']){
    assert.throws(()=>command(change,key,id,invalid),fails('INVALID_VERSION'));
  }
  assert.equal(command({...change,note:'😀'.repeat(500),due:null},key,id,'"3"').expected,3);
  assert.throws(()=>command({...change,...ref},key,id,'"3"'),fails('INVALID_FORM'));
  assert.throws(()=>command({...change,action:'attach'},key,id,'"3"'),fails('INVALID_FORM'));
  assert.throws(()=>command({...change,action:'finish'},key,id,'"3"'),fails('INVALID_FORM'));
});
test('F03/F06: every action and every prior state, including accidentally skipping review',()=>{
  const fixture={pending:{note:'pending',start:'working',attach:'pending'},working:{note:'working',attach:'working',finish:'closed'},closed:{reopen:'working'}};
  for(const status of ['pending','working','closed'] as const){
    for(const action of ['note','start','finish','reopen','attach'] as const){
      const expected=(fixture[status] as Record<string,string>)[action];
      if(expected)assert.equal(nextStatus(status,action),expected);
      else assert.throws(()=>nextStatus(status,action),fails('INVALID_TRANSITION'));
    }
  }
});
