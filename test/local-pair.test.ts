import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileText,parseUniqueJson} from '../src/runtime/input-format.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {buildSupplementPlan,changedSlots,applySupplement} from '../src/runtime/supplements.ts';
import {createSession} from '../scripts/standalone/session.js';
import {runDiagnosis} from '../scripts/standalone/engine.js';
import {createPair} from '../scripts/local-update/pair.js';

const api={fileText,parseUniqueJson,buildSupplementPlan,changedSlots,applySupplement,browserVersion:versionOf};
const session=()=>createPair(api,{createSession});
const blob=(x:any)=>new Blob([JSON.stringify(x)]);
const scope=(r:any)=>({runId:r.runId,inputVersion:r.inputVersion});
const prepare=(obj:any)=>({type:'pair',file:blob(obj)});
const pack=(obj:any)=>({type:'pack',...scope(obj.current.report),
  parentRunId:obj.previous.report.runId,parentVersion:obj.previous.report.inputVersion,
  files:{'previous-input':blob(obj.previous.input),'previous-report':blob(obj.previous.report),
    input:blob(obj.current.input),report:blob(obj.current.report)}});
const diagnose=(input:any)=>runDiagnosis({input,inputVersion:versionOf(input)},versionOf(input));
async function pair(){
  const input=JSON.parse(await readFile('data/rehearsal/gap.json','utf8'));
  const report=await diagnose(input);
  const plan=buildSupplementPlan(report,report.inputVersion),patch=plan.demo!;
  const next=applySupplement(input,plan,patch);
  const revision={parentRunId:report.runId,parentVersion:report.inputVersion,sequence:1,changes:changedSlots(plan,patch),
    previous:{outcome:report.outcome,changeRatio:report.salesSummary.changeRatio,cause:null,missing:plan.total}};
  return {schema:'commerce.diagnosis-pair.v1',previous:{input,report},current:{input:next,
    report:{...await diagnose(next),revision}}};
}
// Compare against the actual saved JSON. Optional runtime properties with
// value undefined have no representation in a downloaded report.
const obj=JSON.parse(JSON.stringify(await pair()));
test('L60–65: a paired file validates all four parts, matches both reports and allows current facts only',async()=>{
  const a=session();
  const result=await a.perform(pack(obj));
  assert.ok(result.file instanceof Blob);assert.deepEqual(JSON.parse(await result.file.text()),obj);
  assert.equal(result.inputVersion,obj.current.report.inputVersion);
  await assert.rejects(a.perform(pack(obj)));a.close();
  const s=session();
  const displayed=await s.perform({type:'pair',file:result.file});
  assert.equal(displayed.phase,'paired');assert.equal(displayed.duration,null);assert.equal(displayed.outcome,'investigate');
  assert.equal(displayed.delta.previous.outcome,'uncertain');assert.equal(displayed.delta.remaining,0);
  assert.equal(displayed.delta.previous.inputVersion,obj.previous.report.inputVersion);
  assert.equal(displayed.delta.changes[0].metric,'price');
  const get=which=>s.perform({type:'export',which,...scope(displayed)});
  for(const [key,expected] of Object.entries({input:obj.current.input,report:obj.current.report,
    'previous-input':obj.previous.input,'previous-report':obj.previous.report})){
    assert.deepEqual(JSON.parse(await get(key)),expected);
  }
  displayed.evidence.length=0;
  const row=await s.perform({type:'evidence',key:obj.current.report.context.items[0].id,...scope(displayed)});
  assert.ok(row.length>0);
  await assert.rejects(get('other'));
  await assert.rejects(s.perform({type:'export',which:'report',...scope(obj.previous.report)}));
  await assert.rejects(s.perform(prepare(obj)));
  s.close();await assert.rejects(get('input'));
});
test('L62–63: a plausible child from independently changed originals fails even if each report is readable',async()=>{
  const copy=structuredClone(obj);
  for(const row of copy.current.input.observations)if(row.metric==='price'&&row.status==='ok'){row.value!+=1;break}
  copy.current.report={...await diagnose(copy.current.input),revision:copy.current.report.revision};
  const reader=createSession();
  const report=await reader.perform({type:'open',file:blob(copy.current.report)});
  assert.equal(await reader.perform({type:'match',...scope(report),file:blob(copy.current.input)}),true);
  reader.close();
  await assert.rejects(session().perform(prepare(copy)),/相邻|补查|两版/);
  await assert.rejects(session().perform(pack(copy)));
  for(const change of [
    x=>x.schema='other',x=>x.unexpected=true,x=>delete x.previous.report,x=>x.previous.data=true,
    x=>x.previous.report.recommendation='new',x=>x.current.report.revision.changes[0].priority='detail',
    x=>x.current.report.revision.parentRunId=x.current.report.runId,x=>x.current.report.revision.sequence++,
    x=>x.current.report.revision.changes[0].reason='error',x=>x.current.report.revision.previous.missing++,
    x=>x.current.report.revision.previous.cause='stockout',x=>x.current.report.revision.previous.changeRatio=0,
    x=>x.current.input.observations.reverse(),x=>x.previous.input=x.current.input,x=>x.previous=x.current,
    x=>delete x.current.report.revision,x=>x.current.report.revision.changes[0].observedDate='2024-11-05'
  ] as ((x:any)=>unknown)[]){
    const bad=structuredClone(obj);change(bad);
    assert.notDeepEqual(bad,obj,String(change));
    await assert.rejects(session().perform(prepare(bad)),String(change));
  }
});
test('L61–64: no duplicate fields, invalid UTF-8, oversized or late inputs, wrong pair or second attempt',async()=>{
  const raw=JSON.stringify(obj),marker='"schema"';
  for(const f of [new Blob(),new Blob([new Uint8Array([255])]),new Blob([raw.replace(marker,'"sch\\u0065ma":"bad",'+marker)]),
    new Blob(['{'.repeat(35)]),new Blob([JSON.stringify([obj])]),{size:35*1048576+1,text(){assert.fail('Should not read')}}]){
    const s=session();
    await assert.rejects(s.perform({type:'pair',file:f}));await assert.rejects(s.perform(prepare(obj)));
  }
  const a=pack(obj);
  for(const field of ['parentRunId','parentVersion','inputVersion','runId'])
    await assert.rejects(session().perform({...a,[field]:'wrong'}));
  await assert.rejects(session().perform({...a,files:{...a.files,extra:blob(obj)}}));
  const s=session(),pending=s.perform(prepare(obj));s.close();
  await assert.rejects(pending);
});

test('L67: same or alternate source, stale dates, absent days, explicit zeros and six days in one change',async()=>{
  const {casesFor}=await import('../scripts/market/generate.ts');
  const {maskedCase,makeChange,twin}=await import('../scripts/revision-pairs/cases.ts');
  const dev=casesFor('development',8);
  const input=dev.find(x=>x.truth.scenario==='supplyHidden')!.input;
  const checks=[{input,mask:twin(dev,input)!},...[0,2,4,6,8,10,12,14].map(n=>maskedCase(dev,n))];
  for(const sample of checks){
    const a=sample.input,r=await diagnose(a),plan=buildSupplementPlan(r,r.inputVersion);
    const body=makeChange(a,sample.mask,plan,2);
    const b=applySupplement(a,plan,body),changed=changedSlots(plan,body);
    const revision={parentRunId:r.runId,parentVersion:r.inputVersion,sequence:1,changes:changed,
      previous:{outcome:r.outcome,changeRatio:r.salesSummary.changeRatio,
        cause:r.outcome==='investigate'?r.verification.initialCause??r.ranking[0].cause:null,missing:plan.total}};
    const next={...await diagnose(b),revision};
    const m={schema:obj.schema,previous:{input:a,report:r},current:{input:b,report:next}};
    const s=session();
    const result=await s.perform(prepare(m));
    assert.equal(result.delta.changes.length,plan.total);assert.equal(result.delta.remaining,0);
    if(sample.mask.rows.length>1){
      assert.equal(result.delta.changes.length,6);
      assert.ok(body.entries.every(x=>x.value===0));
      const wrong=structuredClone(m);wrong.current.report.revision.changes.reverse();
      await assert.rejects(session().perform(prepare(wrong)));
    }
    s.close();
  }
});
