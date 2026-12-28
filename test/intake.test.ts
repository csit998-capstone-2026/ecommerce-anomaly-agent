import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBusinessDataset } from '../src/data/json-tools.ts';
import { buildDatasetValidationSummary,acceptBusinessInput } from '../src/runtime/intake.ts';
import { METRIC_UNITS } from '../src/domain/contracts.ts';

const gap=()=>loadBusinessDataset('data/rehearsal/gap.json');
test('R24: one reason per unavailable day, zero is usable and duplicates cannot inflate coverage',async()=>{
  const sample=await gap();
  const input=structuredClone(sample);
  const raw=input.observations.filter(x=>x.metric==='units_sold').sort((a,b)=>a.observedDate.localeCompare(b.observedDate));
  const other={...raw[0]!,source:'private-dashboard-name',observationId:'other',value:0};
  input.observations.push(other,{...raw[1]!,source:'private-customer',observationId:'second'});
  raw[2]!.sourceUpdatedAt='2019-08-01T00:00:00Z';
  Object.assign(raw[3]!,{value:null,status:'missing'});
  Object.assign(raw[4]!,{value:null,status:'error',error:'private-raw-error'});
  raw[5]!.value=0;
  input.observations.push({...raw[5]!,status:'missing',value:null,observationId:'stale-alt',source:'absent'});
  input.observations=input.observations.filter(r=>![raw[6],raw[7]].includes(r));
  const check=buildDatasetValidationSummary(acceptBusinessInput(input));
  const baseline=check.metrics.find(r=>r.metric==='units_sold')!.baseline;
  assert.equal(baseline.usableDays,baseline.totalDays-6);
  assert.equal(baseline.validDays,baseline.usableDays+1);
  assert.equal(baseline.absentDays,2);
  assert.equal(baseline.conflictDays,1);
  assert.equal(baseline.invalidDays,3);
  assert.equal(check.readiness.level,'incomparable');
  const ranges=check.repairs.segments;
  assert.equal(ranges[0]!.metric,'units_sold');
  assert.equal(ranges[0]!.reason,'conflict');
  assert.deepEqual(ranges.find(r=>r.metric==='units_sold'&&r.reason==='absent'),{
    metric:'units_sold',window:'baseline',start:raw[6]!.observedDate,end:raw[7]!.observedDate,days:2,reason:'absent'});
  for(const row of check.metrics)for(const w of [row.baseline,row.anomaly]){
    assert.equal(w.usableDays+w.invalidDays+w.absentDays+w.conflictDays,w.totalDays);
    assert.equal(w.usableRatio,w.usableDays/w.totalDays);
  }
  assert.doesNotMatch(JSON.stringify(check),/private-|observationId|sourceUpdatedAt|fetchedAt|"value"/);
});

test('R25: empty calendars use ranges even for large windows and sparse issues are bounded',async()=>{
  const input=await gap();
  input.observations=[];
  input.diagnosisCase.baselineWindow.start='0001-01-01';
  const result=buildDatasetValidationSummary(acceptBusinessInput(input));
  assert.equal(result.repairs.totalSegments,2*Object.keys(METRIC_UNITS).length);
  assert.equal(result.repairs.truncated,false);
  assert.ok(result.repairs.segments.some(x=>x.days>500000));
  const alternating=await gap();
  alternating.observations=alternating.observations.filter(x=>Number(x.observedDate.slice(-2))%2!==0);
  const spiky=buildDatasetValidationSummary(acceptBusinessInput(alternating));
  assert.ok(spiky.repairs.totalSegments>60);
  assert.equal(spiky.repairs.segments.length,60);
  assert.equal(spiky.repairs.truncated,true);
});

test('R26: all rejections carry a non-echoing problem code and a bounded location',async()=>{
  const data=await gap(),first=data.observations[0]!;
  const sales=data.observations.find(r=>r.metric==='units_sold')!;
  const invalid=[
    {patch:{skuId:'private-id'},code:'scope'},
    {patch:{observedDate:'2011-02-31'},code:'day'},
    {patch:{observedDate:'2011-02-28'},code:'day'},
    {patch:{value:3.2},code:'count'},
    {patch:{value:null},code:'number'},
    {patch:{value:-5},code:'number'},
    {patch:{sourceUpdatedAt:'private-unknown'},code:'time'},
    {patch:{sourceUpdatedAt:'2030-09-12T00:00:05Z'},code:'time'},
    {patch:{unit:'private-unit'},code:'unit'},
    {patch:{metric:'unknown'},code:'metric'},
    {patch:{status:'missing'},code:'empty_value'},
    {patch:{status:'error',value:null,error:''},code:'error'},
    {patch:{metric:'price',unit:'CNY',value:1e308},code:'range'},
  ];
  for(const {patch,code} of invalid){
    const input={...data,observations:[{...sales,...patch}]};
    assert.throws(()=>acceptBusinessInput(input),(e:any)=>{
      assert.equal(e.status,400);
      assert.equal(e.message,'Invalid business dataset');
      assert.equal(e.issue.row,1);
      assert.equal(e.issue.code,code);
      assert.doesNotMatch(JSON.stringify(e),/private-/);
      return true;
    });
  }
  assert.throws(()=>acceptBusinessInput({...data,observations:[first,first]}),
    {issue:{row:2,related:1,field:'observationId',code:'duplicate_id'}});
  assert.throws(()=>acceptBusinessInput({...data,observations:[first,{...first,observationId:'x'}]}),
    {issue:{row:2,related:1,field:'source',code:'duplicate_day'}});
  assert.throws(()=>acceptBusinessInput({...data,observations:[{...sales,value:Number.MAX_SAFE_INTEGER},
    {...sales,value:123,source:'other',observationId:'x'}]}),{issue:{row:2,field:'value',code:'range'}});
  assert.throws(()=>acceptBusinessInput({...data,diagnosisCase:{...data.diagnosisCase,
    anomalyWindow:data.diagnosisCase.baselineWindow}}),{issue:{field:'diagnosisCase',code:'period'}});
});
