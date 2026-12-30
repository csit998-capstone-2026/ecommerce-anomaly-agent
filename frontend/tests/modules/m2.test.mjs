import test from 'node:test';
import assert from 'node:assert/strict';
import {create,modules,run,StoreData} from '../../store.mjs';

test('M2 receives trigger metadata first, then only the approved group and one gap',() => {
  const inputs = [];
  const engine = create({m2:{plan(input) {
    inputs.push(input);
    return modules.m2.plan(input);
  }}});
  const report = engine.run(StoreData.demo());
  const [first,recheck] = inputs;
  assert.equal(inputs.length,2);
  assert.deepEqual(Object.keys(first.items[0]).sort(),['id','key','loss','type']);
  assert.equal(first.items.length,25);
  assert.equal(first.query,null);
  assert.deepEqual(recheck.items,[]);
  assert.equal(recheck.query.id,'rule/1');
  assert.equal(recheck.query.skuIds.length,20);
  assert.ok(!('date' in recheck.query));
  assert.equal(report.schedule.nodes.length,52);
  assert.equal(report.review.trace[0].task.id,recheck.query.id);
  assert.equal(report.review.trace[0].task.level,1);
});

test('M2 may change tie order without changing the evidence or accounting',() => {
  const data = StoreData.demo();
  const engine = create({m2:{plan(input) {
    return modules.m2.plan({...input,items:input.items.toReversed()});
  }}});
  const a = engine.run(data), b = run(data);
  assert.notEqual(a.schedule.nodes[0].id,b.schedule.nodes[0].id);
  assert.deepEqual(a.context,b.context);
  assert.deepEqual(a.review.ranked,b.review.ranked);
});

test('M2 rejects repeated or premature jobs, cross-group sharing and a redirected follow-up',() => {
  for (const corrupt of [
    p => p.rounds[0].push(p.rounds[0][0]),
    p => p.rounds.reverse(),
    p => p.nodes.find(n => n.id.startsWith('scope/')).products.push('SKU-1025'),
    p => p.nodes.find(n => n.id.startsWith('compare/')).deps.shift(),
    p => { if (p.nodes.length === 1) p.nodes[0].id='rule/2'; },
  ]) {
    const engine = create({m2:{plan(input) {
      const plan = modules.m2.plan(input);
      corrupt(plan);
      return plan;
    }}});
    assert.throws(() => engine.run(StoreData.demo()),/M2/);
  }
});
