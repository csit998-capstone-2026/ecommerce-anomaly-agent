import test from 'node:test';
import assert from 'node:assert/strict';
import {create,modules,run,StoreData} from '../../store.mjs';

test('M1 can change triggers without changing the store ledger or the default pipeline',() => {
  const data = StoreData.demo();
  const alternate = create({m1:{detect(input) {
    const row = input.products[0].live[0];
    assert.deepEqual(Object.keys(row).sort(),['date','offer','units','warehouse']);
    const pools = modules.m1.detect(input);
    for (const group of pools) for (const item of group.members) item.collective = false;
    return pools;
  }}});
  const a = alternate.run(data), b = run(data);
  assert.deepEqual([a.flagged.length,b.flagged.length],[22,25]);
  assert.equal(a.schedule.nodes.length,46);
  for (const report of [a,b]) {
    assert.equal(report.groups.reduce((s,g) => s+g.loss,0)-report.offset,3000);
  }
});

test('M1 accounts for each SKU once and rejects cross-window onsets',() => {
  for (const change of [
    pools => pools.pop(),
    pools => pools[0].members.push(pools[0].members[0]),
    pools => { pools[0].onset='2026-06-01'; },
    pools => { pools[0].label='另一个活动'; },
  ]) {
    const engine = create({m1:{detect(input) {
      const pools = modules.m1.detect(input);
      change(pools);
      return pools;
    }}});
    assert.throws(() => engine.run(StoreData.demo()),/M1/);
  }
});

test('A quiet store stops after M1 without an empty plan or any reads',() => {
  const data = StoreData.demo();
  for (const p of data.products) for (const row of p.rows) row.units=1;
  const engine = create({m2:{plan:() => assert.fail('unexpected schedule')}});
  const report = engine.run(data);
  assert.deepEqual(report.flow.map(x => x.stage),['M1']);
  assert.equal(report.review.stop,'本轮无异常商品');
  assert.equal(report.review.spent,0);
});
