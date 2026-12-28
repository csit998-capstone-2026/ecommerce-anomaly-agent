import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import type {BusinessDataset as Input} from '../../src/data/json-tools.ts';
import type {Metric,Observation} from '../../src/domain/contracts.ts';
import {METRIC_UNITS} from '../../src/domain/contracts.ts';
import type {SupplementPlan} from '../../src/runtime/supplements.ts';
import type {casesFor} from '../market/generate.ts';
import {acceptBusinessInput} from '../../src/runtime/intake.ts';

type Sample=ReturnType<typeof casesFor>;
type Key=Pick<Observation,'observedDate'|'metric'>;
export type Mask={
  rows:Observation[];source:string;original:Input;reason:'absent'|'stale'|'missing'|'error';
};
const other='核实日报';
const code=(x:Key)=>x.observedDate+'/'+x.metric;
const current=(x:Observation)=>x.status==='ok'&&x.value!==null&&!!x.sourceUpdatedAt&&
  Date.parse(x.sourceUpdatedAt)>=Date.parse(x.observedDate);
const day=(s:string,n:number)=>new Date(Date.parse(s)+n*86400000).toISOString().slice(0,10);
function index(rows:Observation[]){
  const map=new Map<string,Observation[]>();
  for(const x of rows){
    const k=code(x);if(!map.has(k))map.set(k,[]);
    map.get(k)!.push(x);
  }
  return map;
}
function aligned(input:Input,original:Input){
  const {caseId:a,...scope}=input.diagnosisCase,{caseId:b,...twin}=original.diagnosisCase;
  assert.deepEqual(scope,twin);assert.ok(input.synthetic&&original.synthetic);
  assert.equal(input.provenance,original.provenance);
  assert.ok(original.observations.every(current));
  for(const data of [input,original])acceptBusinessInput(data);
}
export function checkMissing(input:Input,original:Input){
  aligned(input,original);
  const a=index(input.observations),b=index(original.observations);
  assert.equal(a.size,b.size);assert.equal(a.size,input.observations.length);assert.equal(b.size,original.observations.length);
  const rows:Observation[]=[];
  for(const [key,[clean]] of b){
    const actual=a.get(key)?.[0];assert.ok(actual&&clean);
    const {observationId:_,caseId:__,...facts}=actual;
    const {observationId:___,caseId:____,...ref}=clean;
    if(current(actual)){assert.deepEqual(facts,ref);continue}
    assert.deepEqual(facts,{...ref,value:null,status:'missing',sourceUpdatedAt:null});
    rows.push(clean);
  }
  assert.ok(rows.length);return rows;
}
export function twin(sample:Sample,input:Input):Mask|undefined{
  const d=sample.find(e=>input.diagnosisCase.caseId===e.input.diagnosisCase.caseId);
  assert.ok(d);assert.deepEqual(d.input,input);
  const name=d.truth.scenario;
  if(name!=='visitsHidden'&&name!=='supplyHidden')return;
  const metric=name==='visitsHidden'?'visitors':'stock_on_hand';
  const original=sample.find(e=>e.truth.scenario===(name==='visitsHidden'?'visits':'supply'))!.input;
  const rows=checkMissing(input,original);
  assert.ok(rows.every(r=>r.metric===metric));return {rows,source:other,original,reason:'missing'};
}
const metrics:Metric[]=['units_sold','visitors','paid_orders','stock_on_hand','price','promotion_active'];
const faults=['absent','missing','error','stale'] as const;
export function maskedCase(sample:Sample,id:number){
  assert.ok(Number.isSafeInteger(id)&&id>=0&&id<96);
  const original=sample.find(e=>e.truth.scenario==='payment')!.input;
  const input=structuredClone(original),d=input.diagnosisCase;
  const metric=metrics[Math.floor(id/16)]!,reason=faults[Math.floor(id/4)%4]!;
  const date=id%2?d.anomalyWindow.start:d.baselineWindow.start;
  const pos=input.observations.findIndex(row=>row.metric===metric&&row.observedDate===date);
  const row=input.observations[pos]!,saved=original.observations[pos]!;
  const source=id%4<2?saved.source:other;
  if(reason==='absent')input.observations.splice(pos,1);
  else if(reason==='stale')row.sourceUpdatedAt=day(date,-1)+'T22:00:00Z';
  else{
    row.value=null;row.sourceUpdatedAt=null;row.status=reason;
    if(reason==='error')row.error='Source unavailable';
  }
  aligned(input,original);
  const mask:Mask={original,rows:[saved],reason,source};
  return {input,mask};
}
export function restored(input:Input,mask:Mask){
  aligned(input,mask.original);
  const rows=index(input.observations);
  assert.equal(index(mask.original.observations).size,mask.original.observations.length);
  let complete=true;
  for(const original of mask.original.observations){
    const usable=rows.get(code(original))?.filter(current)??[];
    if(!usable.length){
      assert.ok(mask.rows.some(x=>code(x)===code(original)));complete=false;
    }else{
      assert.equal(usable.length,1);
      assert.equal(usable[0]!.value,original.value);
    }
    rows.delete(code(original));
  }
  assert.equal(rows.size,0);return complete;
}

export function makeChange(input:Input,mask:Mask,plan:SupplementPlan,round:number){
  assert.ok(round===1||round===2);
  const source=mask.source,stamp=input.diagnosisCase.anomalyWindow.end;
  const selected=plan.slots.slice(0,round===1?1:60);
  assert.ok(selected.length);
  const entries=selected.map(slot=>{
    assert.equal(slot.reason,mask.reason);
    const clean=mask.rows.find(x=>code(x)===code(slot));assert.ok(clean&&current(clean));
    assert.ok(!input.observations.some(x=>code(x)===code(slot)&&current(x)));
    return {metric:slot.metric,observedDate:slot.observedDate,value:clean.value!};
  });
  return {source,sourceUpdatedAt:stamp+'T22:30:00.000Z',fetchedAt:stamp+'T23:00:00.000Z',entries};
}
export type Patch=ReturnType<typeof makeChange>;
export function checkScope(before:Input,after:Input,plan:SupplementPlan,patch:Patch){
  const expected=structuredClone(before),rows=expected.observations;
  const {schemaVersion,caseId,storeId,skuId}=before.diagnosisCase;
  const {source,sourceUpdatedAt,fetchedAt}=patch;
  assert.ok(patch.entries.length&&patch.entries.length<=plan.slots.length);
  const eligible=new Set(plan.slots.map(code));
  for(const entry of patch.entries){
    assert.ok(eligible.delete(code(entry)));
    const {metric,observedDate,value}=entry;
    const existing=rows.filter(o=>code(o)===code(entry));
    assert.ok(existing.every(x=>!current(x)));
    const pos=rows.findIndex(o=>code(o)===code(entry)&&o.source===source);
    const facts={schemaVersion,caseId,storeId,skuId,metric,observedDate,source,sourceUpdatedAt,fetchedAt,
      value,unit:METRIC_UNITS[metric]};
    const observationId='supplement-'+hash('sha256',JSON.stringify(facts));
    rows[pos<0?rows.length:pos]={...facts,status:'ok',observationId};
  }
  assert.deepEqual(after,expected);return true;
}

// Rebuild the expected list directly from the input. Do not validate the
// service plan with the same daily projection and planner it used to build it.
export function compareReads(input:Input,r:any,plan:SupplementPlan){
  const checked=[...new Set<Metric>(r.queriedMetrics)],keys=new Map<string,Observation>();
  for(const x of input.observations)if(checked.includes(x.metric))keys.set(x.observationId,x);
  for(const x of r.observations){
    assert.deepEqual(x,keys.get(x.observationId));assert.ok(keys.delete(x.observationId));
  }
  assert.equal(keys.size,0);
  const groups=index(input.observations),{baselineWindow:b,anomalyWindow:a}=input.diagnosisCase;
  const byPriority={onset:[],sales:[],detail:[]} as Record<'onset'|'sales'|'detail',Key[]>;
  const conflicts:Key[]=[];
  assert.ok(!plan.bulkRequired&&!plan.demo);
  const timing=r.verification.timingGap;
  const targeted=timing?.metrics??(timing?.cause==='stockout'?['stock_on_hand']:['promotion_active','price']);
  for(const [window,period] of [['anomaly',a],['baseline',b]] as const){
    for(let date=period.start;date<=period.end;date=day(date,1))for(const metric of checked){
      const item={metric,observedDate:date};
      const hits=groups.get(code(item))??[];
      const distinct=new Set(hits.filter(current).map(v=>v.value));
      if(distinct.size>1)conflicts.push(item);
      if(distinct.size)continue;
      const reason=!hits.length?'absent':hits.some(x=>x.status==='ok')?'stale':
        hits.some(x=>x.status==='error')?'error':'missing';
      const priority=timing?.day===date&&targeted.includes(metric)?'onset':metric==='units_sold'?'sales':'detail';
      const slot={...item,window,reason,priority};
      byPriority[priority].push(slot);
    }
  }
  const slots=Object.values(byPriority).flat();
  assert.deepEqual(plan,{slots:slots.slice(0,60),total:slots.length,conflictCount:conflicts.length,
    conflicts:conflicts.slice(0,5),bulkRequired:false});
  return true;
}
