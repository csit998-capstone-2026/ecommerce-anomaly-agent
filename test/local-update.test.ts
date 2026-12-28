import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {inspectInput,runDiagnosis} from '../scripts/standalone/engine.js';
import {reopen,matchOriginal} from '../scripts/standalone/report.js';
import {createSession} from '../scripts/standalone/session.js';
import {browserVersion,localInputToIso} from '../web/intake.js';
import {buildSupplementPlan,applySupplement,changedSlots} from '../src/runtime/supplements.ts';
import {versionOf,digestOf} from '../src/runtime/requests.ts';
import {createUpdate,changeFromForm} from '../scripts/local-update/session.js';

const fields={browserVersion,localInputToIso,applySupplement,buildSupplementPlan,changedSlots};
const blob=(m:unknown)=>new Blob([JSON.stringify(m)]);
const bind=(r:any)=>({runId:r.runId,inputVersion:r.inputVersion});
const form={source:'合成练习',updated:'2026-11-27T15:00',fetched:'2026-11-27T16:00',values:['415']};
const prepare=(r:any,data:any)=>({type:'prepare',...bind(r),file:blob(r),original:blob(data)});
const preview=(r:any,form:any)=>({type:'preview-update',...bind(r),form});
const commit=(r:any,form:any,ticket:any)=>({type:'confirm-update',...bind(r),form,ticket});
const local=(emit=(_:any)=>{})=>createUpdate(fields,{createSession},emit);
async function sample(file:string){
  const x=await inspectInput(await readFile(file+'.json','utf8'));
  const r=reopen(JSON.stringify(await runDiagnosis(x,x.inputVersion)));
  const begin=prepare(r,x.input);
  return {...x,r,begin};
}
const gap=await sample('data/rehearsal/gap'),two=await sample('examples/two-price-gaps');

test('L29–35: only a matched original enables the supplemental review and a local change agrees with the service',async()=>{
  const {r,input,begin}=gap;
  const damaged=structuredClone(input);
  damaged.observations.reverse();
  const altered=structuredClone(r);altered.recommendation='wrong';
  for(const m of [{...begin,original:undefined},{...begin,original:blob(two.input)},{...begin,original:blob(damaged)},
    {...begin,file:blob(altered)},{...begin,file:blob(two.r)},{...begin,inputVersion:two.inputVersion},
    {...begin,runId:two.r.runId},{...begin,file:blob(input)}])await assert.rejects(local().perform(m));
  const events:any[]=[],s=local(e=>events.push(e));
  const gapPlan=buildSupplementPlan(r,r.inputVersion);
  const plan=await s.perform(begin);
  assert.deepEqual(plan.slots,gapPlan.slots);
  assert.deepEqual(plan.example.values,['415']);
  await assert.rejects(s.perform(begin));
  const a=await s.perform(preview(r,plan.example));
  const original=applySupplement(input,gapPlan,gapPlan.demo);
  assert.equal(a.ticket.childVersion,versionOf(original));
  assert.equal(a.ticket.intentVersion,digestOf(['supplement',r.runId,r.inputVersion,versionOf(original),gapPlan.demo]));
  assert.deepEqual(a.changes,gapPlan.slots);
  assert.equal(events.length,0);
  for(const m of [commit(two.r,plan.example,a.ticket),commit(r,{...plan.example,values:['416']},a.ticket),
    commit(r,plan.example,{...a.ticket,childVersion:r.inputVersion}),commit(r,plan.example,{...a.ticket,intentVersion:r.inputVersion})])
    await assert.rejects(s.perform(m));
  assert.equal(events.length,0);
  const confirmed=commit(r,plan.example,a.ticket);
  const replies=await Promise.all(Array.from({length:14},()=>s.perform(confirmed)));
  assert.equal(new Set(replies.map(v=>v.runId)).size,1);
  const result=replies[0];
  assert.equal(result.phase,'diagnosed');assert.ok(result.revision);
  assert.equal(result.outcome,'investigate');assert.equal(result.delta.previous.outcome,'uncertain');
  assert.equal(result.delta.previous.runId,r.runId);assert.equal(result.delta.remaining,0);
  const get=(which:string)=>s.perform({type:'export',...bind(result),which});
  const child=reopen(await get('report'));
  assert.equal(events.length,child.trace.length);
  assert.equal(child.revision.sequence,1);
  assert.deepEqual(child.revision.changes,gapPlan.slots);
  assert.equal(child.revision.parentRunId,r.runId);
  assert.deepEqual(JSON.parse(await get('input')),original);
  assert.ok(await matchOriginal(child,await get('input')));
  assert.deepEqual(JSON.parse(await get('previous-report')),r);
  assert.deepEqual(JSON.parse(await get('previous-input')),input);
  const a2=await s.perform({type:'question',...bind(result),text:'主要依据是什么？'});
  assert.equal(a2.mode,'local-report');
  await assert.rejects(s.perform({type:'question',...bind(r),text:'价格呢？'}));
  await assert.rejects(s.perform(preview(r,form)));
  await assert.rejects(s.perform({...confirmed,form:{...confirmed.form,source:'other'}}));
  assert.equal((await s.perform(confirmed)).runId,result.runId);
  s.close();await assert.rejects(get('report'));
});

test('L30/L33/L34: a pending preview, invalid edit and issued ticket cannot be replayed after the matching view is lost',async()=>{
  const {begin,r}=two,s=local();
  const plan=await s.perform(begin);
  assert.equal(plan.total,2);assert.ok(!plan.example);
  const f={...form,values:['415','']};
  const pending=s.perform(preview(r,f));
  await s.perform({type:'revoke',...bind(r)});
  await assert.rejects(pending);
  const a=await s.perform(preview(r,f));
  await assert.rejects(s.perform(preview(r,{...f,values:['-1','']})));
  await assert.rejects(s.perform(commit(r,f,a.ticket)));
  const b=await s.perform(preview(r,f));
  assert.notDeepEqual(b.ticket,a.ticket);
  await assert.rejects(s.perform(commit(r,f,a.ticket)));
  const child=await s.perform(commit(r,f,b.ticket));
  assert.equal(child.delta.remaining,1);
  const t=local(),current=await t.perform({type:'prepare',...bind(child),
    file:new Blob([await s.perform({type:'export',...bind(child),which:'report'})]),
    original:new Blob([await s.perform({type:'export',...bind(child),which:'input'})])});
  assert.deepEqual(current.slots.map((x:any)=>x.observedDate),['2024-11-05']);
  const c=await t.perform(preview(child,form));
  const next=await t.perform(commit(child,form,c.ticket));
  const stored=reopen(await t.perform({type:'export',...bind(next),which:'report'}));
  assert.equal(stored.revision.sequence,2);assert.equal(stored.revision.parentRunId,child.runId);
  assert.equal(next.delta.remaining,0);
});

test('L32: never coerce whitespace, negative numbers, invalid flags, rounded counters or unrelated values into a correction',async()=>{
  const {r}=gap;
  const p=buildSupplementPlan(r,r.inputVersion);
  const parse=(metric:string,f:any)=>changeFromForm(fields,{...p,slots:[{...p.slots[0],metric}]},f);
  for(const [m,value] of [['price','-1'],['price','1e3'],['price','1.30000000000000001'],['price','0.009x'],
    ['paid_orders','0.2'],['stock_on_hand','9007199254740993'],['visitors','1.00000000000000000001'],
    ['promotion_active','2'],['price','  '],['units_sold','3.6']])assert.throws(()=>parse(m,{...form,values:[value]}));
  for(const f of [{...form,updated:''},{...form,fetched:'2024-01-01T01:00'}, {...form,source:' '},
    {...form,values:[null]},{...form,values:[]},{...form,values:['','500']},{...form,override:true}])
    assert.throws(()=>parse('price',f));
  for(const [v,n] of [['0',0],['2.109',2.109],['2.00',2],['0.00000001',1e-8]]){
    assert.equal(parse('price',{...form,values:[v]}).entries[0].value,n);
  }
  const s=local(),a=await sample('data/rehearsal/weekday'),plan=await s.perform(a.begin);
  assert.ok(!plan.example);
  const f={...form,values:['0','14']};
  const b=await s.perform(preview(a.r,f));
  assert.equal(b.changes.length,2);
  const child=await s.perform(commit(a.r,f,b.ticket));
  const output=JSON.parse(await s.perform({type:'export',...bind(child),which:'input'}));
  assert.deepEqual(output.observations.slice(-2).map((v:any)=>v.value),[0,14]);
});

test('L34: interrupted confirmation cannot resurrect an old result',async()=>{
  const s=local(),p=await s.perform(gap.begin),a=await s.perform(preview(gap.r,p.example));
  const request=s.perform(commit(gap.r,p.example,a.ticket));
  s.close();await assert.rejects(request);await assert.rejects(s.perform(commit(gap.r,p.example,a.ticket)));
});

test('L31/L34: stale local time, a conflict and a missing original row cannot be silently overwritten',async()=>{
  const data=structuredClone(gap.input),price=data.observations.find((x:any)=>x.metric==='price'&&x.status==='ok');
  data.observations.push({...price,observationId:'row-conflict',source:'another',value:price.value+2});
  const d=await inspectInput(JSON.stringify(data));
  const r=reopen(JSON.stringify(await runDiagnosis(d,d.inputVersion)));
  const s=local(),p=await s.perform(prepare(r,d.input));
  const direct=buildSupplementPlan(r,r.inputVersion);
  assert.equal(p.conflictCount,direct.conflictCount);
  assert.equal(p.conflictCount,1);
  assert.ok(!p.slots.some((x:any)=>x.observedDate===price.observedDate&&x.metric==='price'));
  assert.ok(!p.example);
  const old={...form,updated:'2024-09-11T12:00'};
  await assert.rejects(s.perform(preview(r,old)));
  const inconsistent=structuredClone(data);inconsistent.observations.shift();
  await assert.rejects(local().perform(prepare(r,inconsistent)));
});

test('L33/L34: no publication when a preview and the new parent data disagree or the child archive cannot be matched',async()=>{
  let pulse=0;
  for(const which of ['input','report','match']){
    let count=0;
    const actor={createSession(progress:any){
      const n=++count,s=createSession(progress);
      return {close:()=>s.close(),async perform(m:any){
        const value=await s.perform(m);
        if(n===2&&which==='input'&&m.type==='input')return {...value,inputVersion:gap.inputVersion};
        if(n===2&&which==='report'&&m.type==='export')return JSON.stringify({...JSON.parse(value),recommendation:'wrong'});
        if(n===3&&which==='match'&&m.type==='match')throw Error('injected');
        return value;
      }};
    }};
    const w=createUpdate(fields,actor,()=>pulse++);
    const p=await w.perform(gap.begin),q=await w.perform(preview(gap.r,p.example));
    await assert.rejects(w.perform(commit(gap.r,p.example,q.ticket)));
    assert.equal(count,3);
    if(which==='input')assert.equal(pulse,0);
    await assert.rejects(w.perform({type:'export',...bind(gap.r),which:'report'}));
    w.close();
  }
  assert.ok(pulse);
});
