import assert from 'node:assert/strict';
import test from 'node:test';
import type { ContextChunk } from '../src/algorithms/context-budget.ts';
import { selectBalancedContext } from '../src/algorithms/context-selection-variant.ts';

function chunk(id: string, category: ContextChunk['category'], importance: number, short: number, full = short + 50): ContextChunk {
  return { id, category, importance, summaryText: id[0]!.repeat(short), fullText: 'Detail'.padEnd(full, '.') };
}
const length = (text: string) => text.length;
const data = [
  chunk('primary', 'sales_change', 1, 4), chunk('copy', 'sales_change', 0.99, 4),
  chunk('price', 'price_change', 0.6, 5), chunk('counter', 'counter_evidence', 0.51, 5),
];

test('M2 variant reserves credible opposing evidence and protects a distinct factor before repeats', () => {
  const ids = (budget: number) => selectBalancedContext(data, budget, length).items.map(i => i.id);
  assert.deepEqual(ids(0), []);
  assert.deepEqual(ids(4), ['primary']);
  assert.deepEqual(ids(9), ['primary', 'counter']);
  assert.deepEqual(ids(14), ['primary', 'price', 'counter']);
  assert.deepEqual(ids(18), ['primary', 'price', 'counter', 'copy']);
  assert.equal(selectBalancedContext(data, 14, length).estimatedTokens, 14);
});

test('M2 variant skips a costly representative when a cheaper one covers the same factor', () => {
  const input = [chunk('large', 'sales_change', 1, 11), ...data];
  const chosen = selectBalancedContext(input, 14, length);
  assert.deepEqual(chosen.items.map(i => i.id), ['primary', 'price', 'counter']);
  assert.deepEqual(chosen.omittedIds, ['large', 'copy']);
  const low = data.map(c => c.id === 'counter' ? { ...c, importance: 0.1 } : c);
  assert.deepEqual(selectBalancedContext(low, 9, length).items.map(t => t.id), ['primary', 'price']);
});

test('M2 variant retains original text, counts it once per representation and prefers full text on a tie', () => {
  const input = [chunk('first', 'counter_evidence', 0.9, 6, 6), chunk('next', 'other', 1, 7, 10)];
  let calls = 0;
  const selected = selectBalancedContext(input, 16, text => { calls++; return text.length; });
  assert.equal(calls, 4);
  assert.deepEqual(selected.items.map(i => i.mode), ['full', 'full']);
  assert.deepEqual(selected.items.map(i => i.text), input.map(c => c.fullText));
  assert.equal(selected.estimatedTokens, 16);
  assert.equal(selectBalancedContext(input, 6, length).items[0]?.id, 'first');
  assert.deepEqual(selectBalancedContext([], 0), { items: [], omittedIds: [], estimatedTokens: 0 });
});

test('M2 variant rejects invalid inputs and decisions do not depend on IDs', () => {
  assert.throws(() => selectBalancedContext(data, -1), /budget/i);
  for (const invalid of [0, -1, Infinity, NaN, 1.5]) {
    assert.throws(() => selectBalancedContext(data, 12, () => invalid), /count/i);
  }
  assert.throws(() => selectBalancedContext([...data, data[1]!], 12), /duplicate/i);
  assert.throws(() => selectBalancedContext([{ ...data[0]!, importance: -1 }], 12), /importance/i);
  assert.throws(() => selectBalancedContext([{ ...data[0]!, summaryText: ' ' }], 12), /text/i);
  assert.throws(() => selectBalancedContext([{ ...data[0]!, category: 'bad' as ContextChunk['category'] }], 12), /category/i);
  const tied = data.map((c, i) => ({ ...c, importance: 1, id: 'z' + i }));
  const reversedIds = tied.map((c, i) => ({ ...c, id: 'a' + (tied.length - i) }));
  const choose = (chunks: ContextChunk[]) => selectBalancedContext(chunks, 14, length).items.map(i => i.text);
  assert.deepEqual(choose(tied), choose(reversedIds));
});

test('M2 variant: for all small budgets, spend matches selected text and covered categories reach the feasible maximum', () => {
  const input = [chunk('heavy', 'stockout', 1, 12), chunk('light', 'stockout', 0.5, 5), ...data];
  const combinations = Array.from({ length: 2 ** input.length }, (_, mask) => {
    const items = input.filter((_, i) => mask & (1 << i));
    const groups = new Set(items.map(item => item.category));
    const cost = items.reduce((n, c) => n + c.summaryText.length, 0);
    return { cost, size: groups.size, both: groups.size > 1 && groups.has('counter_evidence') };
  });
  for (let budget = 0; budget <= 48; budget++) {
    const result = selectBalancedContext(input, budget, length);
    assert.equal(result.estimatedTokens, result.items.reduce((n, c) => n + c.text.length, 0));
    assert.ok(result.estimatedTokens <= budget);
    const feasible = combinations.filter(c => c.cost <= budget);
    const withCounter = feasible.filter(c => c.both);
    const choices = withCounter.length > 0 ? withCounter : feasible;
    const selected = new Set(result.items.map(i => i.id));
    const categories = new Set(input.filter(c => selected.has(c.id)).map(c => c.category));
    if (withCounter.length > 0) assert.ok(categories.has('counter_evidence'));
    assert.equal(categories.size, Math.max(...choices.map(c => c.size)));
    assert.equal(selected.size + result.omittedIds.length, input.length);
    assert.ok(result.omittedIds.every(id => !selected.has(id)));
  }
});

test('M2 variant: randomized small instances agree with exhaustive category coverage under counter protection', () => {
  const categories: ContextChunk['category'][] = [
    'stockout', 'traffic_change', 'sales_change', 'price_change', 'promotion_change', 'counter_evidence',
  ];
  let state = 101;
  const draw = (limit: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
  for (let trial = 0; trial < 1200; trial++) {
    const input = Array.from({ length: 8 }, (_, index) => {
      const category = categories[draw(categories.length)]!;
      const size = 1 + draw(13);
      return chunk(String(index), category, 0.5 + draw(51) / 100, size, 15);
    });
    const oracle = Array.from({ length: 2 ** input.length }, (_, mask) => {
      const selected = input.filter((_, i) => mask & (1 << i));
      const groups = new Set(selected.map(x => x.category));
      return {
        cost: selected.reduce((n, c) => n + c.summaryText.length, 0),
        size: groups.size, both: groups.size > 1 && groups.has('counter_evidence'),
      };
    });
    for (let budget = 0; budget <= 48; budget += 3) {
      const result = selectBalancedContext(input, budget, length);
      const actual = new Set(result.items.map(item => item.category));
      const feasible = oracle.filter(x => x.cost <= budget);
      const paired = feasible.filter(x => x.both);
      if (paired.length) assert.ok(actual.has('counter_evidence'));
      const benchmark = paired.length ? paired : feasible;
      assert.equal(actual.size, Math.max(...benchmark.map(c => c.size)), 'trial ' + trial + ', budget ' + budget);
    }
  }
});
