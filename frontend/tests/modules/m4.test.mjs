import test from 'node:test';
import assert from 'node:assert/strict';
import {create,modules,StoreData} from '../../store.mjs';

test('M4 only gets retained sample references, never raw notes or ungated rule dates',() => {
  const calls = [];
  const engine = create({m4:{rank(input) {
    calls.push(input);
    return modules.m4.rank(input);
  }}});
  const demo = StoreData.demo();
  engine.run(demo,{limit:0,budget:320});
  engine.run(StoreData.readCSV(StoreData.exportCSV(demo)),{limit:0});
  assert.equal(calls.length,2);
  assert.ok(calls[0].kept.some(r => r.text));
  assert.ok(calls[0].kept.every(r => !('full' in r) && !('core' in r)));
  assert.ok(calls[1].kept.every(r => !('body' in r) && !('text' in r)));
  for (const input of calls) {
    assert.deepEqual(input.receipts,[]);
    for (const group of input.groups) for (const sku of group.items) {
      assert.ok([...sku.ref,...sku.live].every(r => !('note' in r) && !('change' in r)));
    }
  }
});

test('M4 can adjust ranking scores independently and M5 recomputes priority',() => {
  const engine = create({m4:{rank(input) {
    const ranking = modules.m4.rank(input);
    ranking.find(r => r.key === 'coupon').score = 60;
    return ranking.sort((a,b) => b.score-a.score);
  }}});
  const {review} = engine.run(StoreData.demo());
  assert.equal(review.candidates[0].value,(60+10)*2200);
  assert.equal(review.trace[0].before.score,60);
});

test('M4 rejects an unpurchased date, a cross-group citation and invalid scores',() => {
  for (const corrupt of [
    r => { r.date='2026-06-10'; },
    r => { r.textIds=['SKU-1021']; },
    r => { r.score=101; },
    r => { r.quality=NaN; }
  ]) {
    const engine = create({m4:{rank(input) {
      const rows = modules.m4.rank(input);
      corrupt(rows.find(r => r.key === 'coupon'));
      return rows;
    }}});
    assert.throws(() => engine.run(StoreData.demo()),/M4/);
  }
});
