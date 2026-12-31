import test from 'node:test';
import assert from 'node:assert/strict';
import {create,modules,run,StoreData} from '../../store.mjs';

function twoOffers() {
  const data = StoreData.demo();
  for (const p of data.products.slice(15,20)) for (const d of p.rows) d.offer='第二活动';
  return data;
}

test('M5 may change which eligible query runs first, without changing the budget',() => {
  const engine = create({m5:{verify(input) {
    const result = modules.m5.verify(input);
    if (result.next) result.next = result.candidates.at(-1).id;
    return result;
  }}});
  const data = twoOffers();
  const chosen = engine.run(data,{limit:1}).review;
  assert.equal(chosen.trace[0].group.label,'第二活动');
  assert.equal(chosen.spent,1);
  assert.equal(chosen.remaining.length,1);
  assert.equal(run(data,{limit:1}).review.trace[0].group.label,'年中满减');
});

test('M5 cannot change cost, release a missing date, exceed budget or repeat a read',() => {
  const alwaysRead = create({m5:{verify(input) {
    const result = modules.m5.verify(input);
    const option = {...input.catalog[0],value:999,allowed:true,price:0};
    return {...result,candidates:[option],next:option.id,stop:''};
  }}});
  const data = StoreData.demo();
  assert.throws(() => alwaysRead.run(data,{limit:0}),/M5/);
  assert.throws(() => alwaysRead.run(data,{limit:2}),/M5/);
  for (const p of data.products) for (const d of p.rows) d.change='';
  assert.throws(() => alwaysRead.run(data),/M5/);
  const blocked = run(data);
  assert.equal(blocked.review.spent,0);
  assert.equal(blocked.review.remaining[0].blocked,'缺少活动生效记录');
});

test('A rule date must come from a row for that campaign, within the data cutoff',() => {
  const data = StoreData.demo();
  for (const p of data.products) for (const d of p.rows) d.change='';
  const stray = data.products[0].rows.at(-1);
  stray.offer='';
  stray.change='2026-06-10';
  const report = run(data);
  assert.equal(report.review.spent,0);
  assert.equal(report.review.initial.find(x => x.key === 'coupon').date,'');
  assert.equal(report.review.remaining[0].blocked,'缺少活动生效记录');
});

test('M5 cannot drop a verdict or claim that a later change explains the initial drop',() => {
  for (const corrupt of [
    v => v.pop(),
    v => { v.find(r => r.late).supported=true; },
    v => { Object.assign(v.find(r => r.late),{late:false,supported:true}); },
    v => { v.find(r => r.key === 'coupon').supported=true; }
  ]) {
    const engine = create({m5:{verify(input) {
      const result = modules.m5.verify(input);
      corrupt(result.verdicts);
      return result;
    }}});
    assert.throws(() => engine.run(StoreData.demo()),/M5/);
  }
});
