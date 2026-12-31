import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {create,modules,run,StoreData} from '../../store.mjs';

test('One immutable scope is reused on feedback, isolated from the next store and its input',() => {
  const stages = [], scopes = [];
  const overrides = {};
  for (const [id,mod] of Object.entries(modules)) {
    const [method] = Object.keys(mod).filter(k => k !== 'affected');
    overrides[id] = {[method](input) {
      stages.push(id);
      scopes.push(input.scope);
      assert.ok(Object.isFrozen(input) && Object.isFrozen(input.scope.dates));
      return mod[method](input);
    }};
  }
  const data = StoreData.demo(), before = structuredClone(data);
  const engine = create(overrides);
  const report = engine.run(data);
  assert.deepEqual(stages,['m1','m2','m3','m4','m5','m2','m3','m4','m5']);
  assert.deepEqual(report.flow.map(s => s.stage),
    ['M1','M2','tools','M3','M4','M5','M2','tools','M3','M4','M5']);
  assert.ok(scopes.every(s => s === scopes[0]));
  assert.deepEqual(data,before);

  data.shop = '另一家店';
  for (const product of data.products) for (const row of product.rows) row.change='';
  const other = engine.run(data);
  assert.notEqual(scopes.at(-1),scopes[0]);
  assert.equal(other.review.spent,0);
  assert.equal(other.review.ranked.find(r => r.key === 'coupon').date,'');
  assert.equal(report.review.ranked.find(r => r.key === 'coupon').date,'2026-06-10');
});

test('No early rule dates or cross-round writes, including when a consumer fails',() => {
  const data = StoreData.demo();
  const initial = run(data,{limit:0});
  assert.ok(initial.review.candidates.every(q => !('date' in q)));
  assert.ok(initial.items.every(p => p.live.every(d => !('change' in d))));
  const engine = create({m4:{rank(input) {
    input.groups[0].items[0].live[0].units=0;
  }}});
  assert.throws(() => engine.run(data),TypeError);
  assert.equal(run(data).loss,3000);
  assert.throws(() => create({m6:{rank(){}}}),/未知模块/);
  assert.throws(() => create({m2:{typo(){}}}),/未知方法/);
});

test('The public input boundary rejects mixed calendars, duplicated SKUs and missing units',() => {
  for (const corrupt of [
    data => { data.products[0].rows[0].date = '2026-06-30'; },
    data => { data.products[1].id = data.products[0].id; },
    data => { data.products[2].rows[0].units = null; },
  ]) {
    const data = StoreData.demo();
    corrupt(data);
    assert.throws(() => run(data),/输入/);
  }
});

test('A module capture can be replayed directly using the same implementation',() => {
  const script = fileURLToPath(new URL('../../../scripts/demo-flow.mjs',import.meta.url));
  for (const id of Object.keys(modules)) {
    const calls = JSON.parse(execFileSync(process.execPath,[script,id],{encoding:'utf8'}));
    assert.equal(calls.length,id === 'm1' ? 1 : 2);
    for (const {method,input,output} of calls) {
      assert.deepEqual(JSON.parse(JSON.stringify(modules[id][method](input))),output);
    }
  }
});
