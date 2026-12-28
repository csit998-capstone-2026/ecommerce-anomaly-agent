import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadBusinessDataset,createJsonReadOnlyTools} from '../src/data/json-tools.ts';
import {diagnoseWithTools,type DiagnosisReport} from '../src/agent/diagnose.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {buildSupplementPlan,applySupplement} from '../src/runtime/supplements.ts';

const gap=()=>loadBusinessDataset('data/rehearsal/gap.json');
const missingDay='2024-11-04';
const form={source:'人工核对的价格导出',sourceUpdatedAt:'2024-11-04T22:30:00Z',fetchedAt:'2024-11-04T23:40:00Z',
  entries:[{metric:'price',observedDate:missingDay,value:415}]};

test('R13: prioritize the actual gap, never list valid rows, hide unqueried fields and bound calendars',async()=>{
  const input=await gap();
  const r=await diagnoseWithTools(input.diagnosisCase,createJsonReadOnlyTools(input),{synthetic:input.synthetic});
  const plan=buildSupplementPlan(r,versionOf(input));
  assert.equal(plan.total,1);
  assert.deepEqual(plan.slots[0],{metric:'price',observedDate:missingDay,reason:'missing',priority:'onset',window:'anomaly'});
  assert.equal(plan.demo?.entries[0].value,415);
  assert.equal(buildSupplementPlan(r,'0'.repeat(64)).demo,undefined);
  assert.equal(buildSupplementPlan({...r,synthetic:false},versionOf(input)).demo,undefined);
  assert.equal(buildSupplementPlan({...r,queriedMetrics:['units_sold']},'test').total,0);
  const long=structuredClone(r);
  long.diagnosisCase.baselineWindow.start='0001-01-01';
  assert.equal(buildSupplementPlan(long,'test').bulkRequired,true);
  const key=r.observations.find(x=>x.metric==='stock_on_hand'&&x.observedDate===missingDay)!;
  const extra={...key,source:'other',value:0,observationId:'extra'};
  const conflict=buildSupplementPlan({...r,observations:[...r.observations,extra]},'test');
  assert.equal(conflict.conflicts.length,1);
  assert.equal(conflict.total,1);
  const empty={...r,observations:[],queriedMetrics:['units_sold','visitors','price']} as DiagnosisReport;
  const limited=buildSupplementPlan(empty,'test');
  assert.equal(limited.total,81);
  assert.equal(limited.slots.length,60);
  assert.ok(limited.slots.some(row=>row.reason==='absent'));
});

test('R14: corrected days leave untouched fields and the archived report intact',async()=>{
  const input=await gap();
  const before=JSON.stringify(input);
  const report=await diagnoseWithTools(input.diagnosisCase,createJsonReadOnlyTools(input));
  const plan=buildSupplementPlan(report,versionOf(input));
  const x=applySupplement(input,plan,form);
  const y=applySupplement(input,plan,form);
  assert.equal(before,JSON.stringify(input));
  assert.deepEqual(x,y);
  assert.equal(x.observations.length,input.observations.length+1);
  assert.notEqual(versionOf(x),versionOf(input));
  assert.equal(x.synthetic,input.synthetic);
  assert.deepEqual(x.diagnosisCase,input.diagnosisCase);
  assert.deepEqual(x.observations.slice(0,-1),input.observations);
  const latest=await diagnoseWithTools(x.diagnosisCase,createJsonReadOnlyTools(x));
  assert.equal(latest.verification.timing?.outcome,'before_offer');
  assert.equal(buildSupplementPlan(latest,'other').total,0);
  const old=input.observations.find(x=>x.status==='missing')!;
  const replace=applySupplement(input,plan,{...form,source:old.source});
  assert.equal(replace.observations.length,input.observations.length);
  assert.ok(!replace.observations.some(x=>x.observationId===old.observationId));
  assert.equal(input.observations.find(x=>x.observationId===old.observationId)?.status,'missing');
});

test('R14: reject invalid changes atomically, including a good value combined with an unauthorized one',async()=>{
  const input=await gap(),before=JSON.stringify(input);
  const r=await diagnoseWithTools(input.diagnosisCase,createJsonReadOnlyTools(input));
  const plan=buildSupplementPlan(r,'test');
  const entry=form.entries[0];
  const changes=[null,[],{}, {...form,synthetic:false},{...form,source:''},{...form,source:'bad\nline'},
    {...form,fetchedAt:'2024-11-04T01:00:00Z'},{...form,sourceUpdatedAt:'2024-11-03T01:00:00Z'},
    {...form,entries:[]},{...form,entries:[entry,entry]},
    {...form,entries:[entry,{...entry,metric:'visitors'}]},
    ...[{value:null},{value:-1},{value:'415'},{value:Infinity},{observedDate:'2024-11-06'},
        {metric:'visitors'},{skuId:'private'},{metric:'__proto__'}].map(p=>({...form,entries:[{...entry,...p}]}))];
  for(const data of changes)assert.throws(()=>applySupplement(input,plan,data),{status:422});
  assert.equal(JSON.stringify(input),before);
});
