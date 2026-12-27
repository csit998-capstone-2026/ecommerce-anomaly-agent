import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createJsonReadOnlyTools,loadBusinessDataset} from '../src/data/json-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {rankCauses} from '../src/algorithms/ranking.ts';
import {answerFromReport} from '../src/assistant/local-report.ts';
import {verifyConclusion} from '../src/algorithms/verification.ts';
import {buildSupplementPlan} from '../src/runtime/supplements.ts';
import {missingAtOnset,onsetLabel} from '../src/algorithms/onset-gap.ts';

const day='2024-11-04';
const offer='price_or_promotion_change';
type Mode='price'|'promo'|'both'|'stock'|'extra';
async function fixture(mode:Mode){
  const d=await loadBusinessDataset('data/rehearsal/gap.json');
  for(const o of d.observations){
    if(o.metric==='price'&&(mode==='promo'||mode==='stock')){
      o.value=415;o.status='ok';o.sourceUpdatedAt=o.fetchedAt;
    }
    if(o.metric==='promotion_active'&&(mode==='promo'||mode==='both'))o.value=o.observedDate<'2024-11-08'?1:0;
    if(o.metric==='stock_on_hand'&&mode==='stock'&&o.observedDate>='2024-11-06')o.value=0;
    if(o.observedDate===day&&(o.metric==='promotion_active'&&['promo','both','extra'].includes(mode)
        ||o.metric==='stock_on_hand'&&mode==='stock')){
      o.status='missing';o.value=null;o.sourceUpdatedAt=null;
    }
  }
  return d;
}

test('R255–257: a measured inactive promotion is never a requested missing price, or vice versa',async()=>{
  for(const [mode,metric,label,wrong] of [
    ['price','price','价格',/促销/],['promo','promotion_active','促销',/价格/],['stock','stock_on_hand','可售库存',/促销|价格/],
    ['extra','price','价格',/促销/],
  ] as const){
    const d=await fixture(mode);
    const r=await diagnoseWithTools(d.diagnosisCase,createJsonReadOnlyTools(d));
    assert.equal(r.verification.status,'insufficient');
    assert.deepEqual(r.verification.timingGap,{day,cause:mode==='stock'?'stockout':offer,metrics:[metric]});
    const plan=buildSupplementPlan(r,'not-the-demo');
    assert.deepEqual(plan.slots.filter(x=>x.priority==='onset').map(x=>x.metric),[metric]);
    if(mode==='extra')assert.equal(plan.slots.find(x=>x.metric==='promotion_active')?.priority,'detail');
    for(const message of [r.verification.reason,r.recommendation,answerFromReport(r,'还需要补查哪些数据？').answer]){
      assert.match(message,new RegExp(day+'.*'+label),mode);
      assert.doesNotMatch(message,wrong);
    }
    const focused=answerFromReport(r,mode==='stock'?'是缺货吗？':mode==='promo'?'是促销结束吗？':'是涨价导致的吗？');
    assert.ok(focused.referenceIds.length,mode);
    assert.match(focused.answer,new RegExp(day+'.*'+label),mode);
  }
});
test('R256: two independent supporting signals survive reversal, but an unread price is not inferred',async()=>{
  const d=await fixture('both');
  const agent=await diagnoseWithTools(d.diagnosisCase,createJsonReadOnlyTools(d));
  assert.ok(!agent.queriedMetrics.includes('price'));
  assert.deepEqual(agent.verification.timingGap?.metrics,['promotion_active']);
  for(const rows of [d.observations,d.observations.toReversed()]){
    const {evidence,ranking}=rankCauses(d.diagnosisCase,rows);
    const v=verifyConclusion(d.diagnosisCase,rows,evidence,ranking,[...new Set(rows.map(o=>o.metric))]);
    assert.deepEqual(v.timingGap,{day,cause:offer,metrics:['price','promotion_active']});
    assert.match(v.reason,/价格和促销/);
    assert.deepEqual(missingAtOnset(day,offer,[...evidence,...evidence].reverse(),rows),['price','promotion_active']);
    assert.equal(onsetLabel(v.timingGap,'price'),'价格');
    assert.equal(onsetLabel(v.timingGap,'promotion_active'),'促销');
  }
});
test('R258: check timestamps, signal membership, direction, cited ids and day independently',async()=>{
  const d=await fixture('extra');
  const rows=d.observations;
  const {evidence}=rankCauses(d.diagnosisCase,rows);
  const signal=evidence.find(e=>e.temporalRole==='uncertain'&&e.cause===offer)!;
  const source=rows.find(o=>o.metric==='price'&&o.observedDate===day)!;
  const other=rows.find(o=>o.metric==='promotion_active'&&o.status==='ok')!;
  const fresh={...source,value:415,status:'ok' as const,observationId:'other',sourceUpdatedAt:source.fetchedAt};
  const stale={...fresh,sourceUpdatedAt:'2024-10-30T00:00:00Z'};
  assert.deepEqual(missingAtOnset(day,offer,[signal],rows),['price']);
  assert.deepEqual(missingAtOnset(day,offer,[signal],[...rows,stale]),['price']);
  assert.deepEqual(missingAtOnset(day,offer,[signal],[...rows,fresh]),[]);
  const distractor={...signal,observationIds:[other.observationId]};
  for(const wrong of [{...distractor,salesDropDay:'2024-11-05'}, {...distractor,cause:'stockout' as const},
    {...distractor,polarity:'contradicts' as const},{...distractor,temporalRole:'after_onset' as const},
    {...distractor,observationIds:['non-existent']}]){
    assert.deepEqual(missingAtOnset(day,offer,[wrong,signal],rows),['price']);
  }
  assert.deepEqual(missingAtOnset(day,offer,[],rows),[]);
  assert.equal(onsetLabel({day,cause:offer,metrics:[]}),'相关');
  assert.equal(onsetLabel({day,cause:offer}),'价格或促销');
});
