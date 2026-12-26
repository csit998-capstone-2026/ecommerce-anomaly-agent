import {test} from 'node:test';
import assert from 'node:assert/strict';
import {start} from './operator-service.ts';
import {METRIC_UNITS} from '../src/domain/contracts.ts';
const date=(day:number)=>'2026-04-'+String(day).padStart(2,'0');
function sample(){
  const id={caseId:'decimal-demo',skuId:'SKU-01',storeId:'SHOP',schemaVersion:1};
  const diagnosisCase={...id,baselineWindow:{start:date(1),end:date(7)},anomalyWindow:{start:date(8),end:date(14)}};
  const observations=[];
  const prices=[3.09,3.09,3.09,3.09,3.09,3.08,3.1];
  for(let i=1;i<=14;i++){
    const data={price:i<=7?3:prices[i-8],units_sold:i<=7?100:65,paid_orders:i<=7?100:65,
      visitors:1000,stock_on_hand:200,promotion_active:0};
    for(const [metric,value] of Object.entries(data)){
      const at=date(i)+'T23:59:59Z';
      observations.push({...id,observationId:metric+'-'+i,source:'daily',metric,value,unit:METRIC_UNITS[metric as keyof typeof METRIC_UNITS],
        observedDate:date(i),sourceUpdatedAt:at,fetchedAt:at,status:'ok'});
    }
  }
  return {diagnosisCase,observations,synthetic:true};
}
test('R179: a 3% price clue survives re-export. Versions remain distinct and raw price rows stay traceable',async t=>{
  const {call,submit,finished}=await start(t);
  const data=sample(),back={...data,observations:data.observations.toReversed()};
  const original=await finished((await submit('threshold',data)).data.statusUrl);
  const reversed=(await call('/api/diagnose-dataset',back)).data;
  assert.notEqual(original.inputVersion,reversed.inputVersion);
  for(const out of [original,reversed]){
    const report=out.report;
    assert.ok(report.queriedMetrics.includes('price'));
    const support=report.evidence.find((e:any)=>e.cause==='price_or_promotion_change'&&e.polarity==='supports');
    assert.ok(support,'a price exactly 3% higher qualifies');
    assert.equal(support.strength,.15);
    assert.equal(support.eventDay,date(8));
    assert.deepEqual(support.observationIds.toSorted(),data.observations.filter(r=>r.metric==='price').map(r=>r.observationId).sort());
  }
  assert.deepEqual(original.report.verification,reversed.report.verification);
  assert.deepEqual(original.report.ranking,reversed.report.ranking);
});
