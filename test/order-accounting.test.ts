import {test} from 'node:test';
import assert from 'node:assert/strict';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {answerFromReport} from '../src/assistant/local-report.ts';
import {buildLedgers} from '../eval/independent-review.ts';
import type {Observation} from '../src/domain/contracts.ts';

function check(family:string,change=(rows:Observation[])=>rows) {
  const {scope,rows}=buildLedgers().find(row=>row.family===family)!;
  const input=change(rows);
  return diagnoseWithTools(scope,{queryMetric:metric=>input.filter(r=>r.metric===metric)});
}
for (const family of ['I','J']) {
  test('a growing visitor denominator is not evidence of lost orders '+family, async()=>{
    const report=await check(family);
    const v=report.verification;
    assert.equal(v.status,'insufficient');
    assert.match(v.reason,/每单件数/);
    assert.match(report.recommendation,/件单量/);
    const stats=v.orderCheck!;
    assert.equal(stats.outcome,'basket_change');
    assert.equal(stats.currentOrders,stats.expectedOrders);
    assert.equal(stats.expectedUnitsPerOrder,3);
    assert.equal(stats.currentUnitsPerOrder,1);
    assert.equal(stats.days,family==='I'?8:6);
    assert.equal(stats.currentUnitsPerOrder*stats.currentOrders,stats.currentUnits);
    assert.match(answerFromReport(report,'为什么销量下降？').answer,/每单件数|件单量/);
    assert.match(answerFromReport(report,'怎么做？').answer,/每单件数|件单量/);
  });
}
test('a late inventory gap limits the claim only when the earlier in-stock phase is sufficient',async()=>{
  const prior=await check('C');
  assert.equal(prior.verification.status,'supported');
  assert.equal(prior.verification.orderCheck?.outcome,'before_gap');
  assert.equal(prior.verification.orderCheck?.days,7);
  assert.match(prior.verification.reason,/库存缺失/);
  assert.match(prior.recommendation,/库存/);
  assert.match(answerFromReport(prior,'为什么销量下降？').answer,/库存/);
  assert.ok(['price','promotion_active'].every(k=>prior.queriedMetrics.includes(k as 'price'|'promotion_active')));
  assert.notEqual((await check('A')).verification.status,'supported');
});
test('missing, stale or conflicting baseline days cannot fill the weekday match',async()=>{
  const report=await check('J',rows=>rows.map(r=>r.metric==='stock_on_hand' && r.value!>0 ?
    {...r,sourceUpdatedAt:'2000-01-01T00:00:00.000Z'}:r));
  assert.equal(report.verification.orderCheck,undefined);
});
test('ordinary conversions retain their evidence, with no new automatic cause',async()=>{
  const report=await check('B');
  assert.equal(report.verification.status,'supported');
  assert.equal(report.verification.orderCheck,undefined);
  assert.equal(report.ranking[0].cause,'conversion_decline');
});
