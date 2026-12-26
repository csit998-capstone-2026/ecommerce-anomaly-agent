import assert from 'node:assert/strict';
import test from 'node:test';
import {
  casesForValidation, developmentRows, summarize, acceptance, score, type Trial,
} from '../eval/m2-balanced.ts';

test('M2 balanced protocol uses separate seeds, varied questions, paired budgets, and opaque inputs', () => {
  const fresh = [...casesForValidation()];
  assert.equal(fresh.length, 8 * 6 * 3 * 5);
  assert.equal(new Set(fresh.map(c => c.id)).size, fresh.length);
  assert.equal(new Set(fresh.map(c => c.seed)).size, 8);
  assert.deepEqual([...new Set(fresh.map(c => c.key.length))].sort(), [2, 3, 4, 5, 6]);
  assert.ok(fresh.some(c => !c.key.some(k => k.counter)));
  assert.ok(fresh.some(c => c.key.filter(k => k.counter).length > 1));
  for (const c of fresh) {
    assert.ok(![17, 43, 89, 137, 241, 503].includes(c.seed));
    assert.ok(c.chunks.every(chunk => Object.keys(chunk).every(
      k => ['id', 'fullText', 'summaryText', 'category', 'importance'].includes(k))));
    assert.equal(new Set(c.chunks.map(t => t.id)).size, c.chunks.length);
    assert.ok(c.key.every(g => g.ids.every(id => c.chunks.some(t => t.id === id && t.summaryText.includes(g.fact)))));
    const [lo, hi] = [[28, 44], [53, 79], [111, 147], [179, 229], [280, 372]][c.band]!;
    assert.ok(c.budget >= lo && c.budget <= hi);
  }
  for (const list of Map.groupBy(fresh, item => [item.seed, item.topic, item.band].join('-')).values()) {
    assert.equal(new Set(list.map(c => c.budget)).size, 1);
    assert.equal(list.length, 3);
    assert.deepEqual(list[0].key.map(t => t.fact), list[2].key.map(t => t.fact));
  }
});

test('M2 balanced protocol counts aliases once, ignores false source matches, and separates any counter from the required one', () => {
  const c = [...casesForValidation()].find(c => c.key.some(k => k.ids.length > 1 && !k.counter))!;
  const goal = c.key.find(k => k.ids.length > 1 && !k.counter)!;
  const copies = goal.ids.map(id => ({ id, text: c.chunks.find(t => t.id === id)!.summaryText }));
  assert.equal(score(c, copies).facts, 1);
  assert.equal(score(c, copies.map(t => ({ ...t, id: 'wrong-source' }))).facts, 0);
  assert.equal(score(c, copies.map(t => ({ ...t, text: 'unrelated' }))).facts, 0);
  const extra = c.chunks.find(item => item.category === 'counter_evidence' && !c.key.some(k => k.ids.includes(item.id)))!;
  const item = score(c, [{ id: extra.id, text: extra.summaryText }]);
  assert.equal(item.anyCounter, 1);
  assert.equal(item.counter, 0);
});

test('M2 balanced protocol reproduces development anchors without counting them as fresh cases', () => {
  const rows: Trial[] = developmentRows();
  const data = summarize(rows);
  assert.equal(rows.length, 384);
  assert.equal(data.complete.facts, 856);
  assert.equal(data.importanceOnly.facts, 848);
  assert.equal(data.utility.facts, 859);
  assert.equal(data.balanced.overflows, 0);
  assert.equal(data.balanced.factsAvailable, 1152);
  assert.equal(data.balanced.counterAvailable, 384);
  assert.equal(acceptance(rows).passed, false);
});
