import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rankCauses } from '../src/algorithms/ranking.ts';
import { verifyConclusion } from '../src/algorithms/verification.ts';
import { makeFixture } from '../src/data/fixtures.ts';
import { diagnoseFixture } from '../src/agent/diagnose.ts';
import { demo } from '../scripts/m4/demo.ts';
import { rankHybridCauses, type M4Input, type TextRecord } from '../scripts/m4/index.ts';
import { dynamicWeights, fitTextWeight } from '../scripts/m4/weights.ts';

const fixture = makeFixture('traffic_decline', 0);
const { caseId, storeId, skuId, anomalyWindow } = fixture.diagnosisCase;
const first = anomalyWindow.start;
function record(id: string, day = first, source = 'ops'): TextRecord {
  return { caseId, storeId, skuId, recordId: id, source, observedDate: day, text: '今日访客减少。' };
}
function event(r: TextRecord, polarity = 'supports', cause = 'traffic_decline') {
  return { recordId: r.recordId, eventDay: r.observedDate, quote: r.text, cause, polarity, status: 'executed' };
}
async function run(records: TextRecord[], events = records.map(r => event(r)), input: M4Input = fixture) {
  const result = await rankHybridCauses({ ...input, records }, { extract: async () => ({ events }) });
  return result.hybrid;
}

test('M4 regularization, per-cause history, different evidence quality and zero denominators', () => {
  const reviews = [{ cause: 'stockout' as const, numeric: 0, text: 1, target: 1 as const }];
  assert.deepEqual(fitTextWeight('stockout', { reviews }), { baseTextWeight: 0.4, reviewCount: 1 });
  assert.equal(fitTextWeight('traffic_decline', { reviews }).baseTextWeight, 0.25);
  assert.deepEqual(dynamicWeights(0.4, 1, 0.5), { numericWeight: 0.75, textWeight: 0.25 });
  assert.ok(dynamicWeights(0.4, 0.5, 1).textWeight > 0.4);
  assert.deepEqual(dynamicWeights(0.4, 0, 0), { numericWeight: 0, textWeight: 0 });
  assert.equal(dynamicWeights(1, 1, 0).numericWeight, 1);
  assert.equal(dynamicWeights(0, 0, 1).textWeight, 1);
  assert.throws(() => dynamicWeights(NaN, 1, 1));
  assert.throws(() => fitTextWeight('stockout', { regularization: 0 }));
  assert.throws(() => fitTextWeight('stockout', { reviews: [{ ...reviews[0]!, numeric: Infinity }] }));
});

test('M4 reuses authorized M3 observations and the M5 numerical contract unchanged', async () => {
  const report = await diagnoseFixture(fixture);
  const { diagnosisCase, observations, queriedMetrics } = report;
  const r = { ...record('a'), text: '今日商品库存为零。' };
  const { evidence, ranking, hybrid } = await rankHybridCauses({ diagnosisCase, observations, records: [r] },
    { extract: async () => ({ events: [event(r, 'supports', 'stockout')] }) });
  assert.deepEqual({ evidence, ranking }, rankCauses(diagnosisCase, observations));
  assert.deepEqual(verifyConclusion(diagnosisCase, observations, evidence, ranking, queriedMetrics), report.verification);
  const stock = hybrid.ranking.find(h => h.cause === 'stockout')!;
  assert.equal(stock.numeric, null);
  assert.equal(stock.score, 1);
  assert.deepEqual(stock.checks, [{ day: first, metrics: ['stock_on_hand'], reason: 'missing_metric' }]);
  assert.equal(hybrid.topTwoGap, 0);
  assert.ok(!queriedMetrics.includes('stock_on_hand'));
});

test('M4 demo reproduces the weighted score, rejects planned actions and isolates a disputed stockout', async () => {
  const { hybrid, verification } = await demo();
  const leader = hybrid.ranking[0]!;
  assert.equal(leader.cause, 'price_or_promotion_change');
  assert.equal(leader.numeric, 0.8);
  assert.equal(leader.textWeight, 0.25);
  assert.ok(Math.abs(leader.score! - 0.85) < 1e-12);
  assert.ok(Math.abs(hybrid.topTwoGap! - 0.55) < 1e-12);
  assert.equal(hybrid.nonExecutedEvents, 1);
  const stock = hybrid.ranking.find(h => h.cause === 'stockout')!;
  assert.equal(stock.checks[0]?.reason, 'numeric_disagreement');
  assert.equal(stock.text, null);
  assert.equal(stock.numeric, stock.score);
  assert.ok(stock.contradictionEvidenceIds.length && stock.events[0]?.references.length);
  assert.equal(verification.status, 'supported');
});

test('M4 preserves references without counting duplicate reports or contradictory votes twice', async () => {
  const a = record('a'), b = record('b'), c = record('c', first, 'service');
  const one = await run([a]);
  const duplicate = await run([a, b]);
  assert.equal(one.ranking[0]?.score, duplicate.ranking[0]?.score);
  assert.equal(duplicate.ranking[0]?.textQuality, 0.5);
  assert.equal(duplicate.ranking[0]?.events[0]?.references.length, 2);
  assert.equal((await run([a, c])).ranking[0]?.textQuality, 1);
  const clash = await run([a, c], [event(a), event(c, 'contradicts')]);
  const top = clash.ranking[0]!;
  assert.equal(top.textWeight, 0);
  assert.deepEqual(top.checks, [{ day: first, metrics: ['visitors'], reason: 'opposing_text' }]);
  assert.equal(top.events.length, 2);
  assert.ok(top.events.every(e => e.conflict === 'opposing_text'));
});

test('M4 discounts later events, is invariant to record order and can change review priority', async () => {
  const a = record('a'), b = record('b', '2026-09-10');
  const both = await run([a, b]);
  assert.deepEqual(both, await run([b, a]));
  assert.equal(both.ranking[0]?.text, 0.6);
  assert.equal(both.ranking[0]?.events[1]?.timing, 'later');
  const input = { diagnosisCase: fixture.diagnosisCase, observations: fixture.observations
    .filter(r => ['units_sold', 'visitors'].includes(r.metric)).map(r =>
      r.metric === 'visitors' ? { ...r, value: r.observedDate < first ? 200 : 160 } : r) };
  const stock = { ...a, text: '今日无货。' };
  const adjusted = await run([stock], [event(stock, 'supports', 'stockout')], input);
  assert.equal(adjusted.ranking[0]?.cause, 'stockout');
  assert.equal(adjusted.ranking[1]?.cause, 'traffic_decline');
  assert.ok(adjusted.ranking[0]?.checks.length);
});

test('M4 skips model calls on normal, conflicting or missing sales and defers without evidence', async () => {
  const sales = fixture.observations.filter(row => row.metric === 'units_sold');
  let calls = 0;
  for (const observations of [[], sales.map(row => ({ ...row, value: 20 })),
      [...sales, { ...sales[0]!, value: 500, observationId: 'conflict', source: 'other' }]]) {
    const { hybrid } = await rankHybridCauses({ ...fixture, observations, records: [record('a')] },
      { extract: async () => { calls++; return { events: [] }; } });
    assert.equal(hybrid.extraction, 'skipped');
    assert.ok(hybrid.ranking.every(h => h.score === null));
    assert.equal(hybrid.topTwoGap, null);
  }
  assert.equal(calls, 0);
  const { hybrid } = await rankHybridCauses({ ...fixture, observations: sales });
  assert.equal(hybrid.sales, 'decline');
  assert.ok(hybrid.ranking.every(h => h.score === null));
  assert.equal(hybrid.topTwoGap, null);
});

test('M4 keeps numerical ranking and citations on provider failure, with scores on a common scale', async () => {
  const offer = makeFixture('price_or_promotion_change', 0);
  const { caseId, skuId } = offer.diagnosisCase;
  const original = rankCauses(offer.diagnosisCase, offer.observations);
  const { evidence, ranking, hybrid } = await rankHybridCauses({ ...offer, records: [{ ...record('x'), caseId, skuId }] },
    { extract: async () => { throw Error('private data'); } });
  assert.equal(hybrid.extraction, 'failed');
  assert.ok(hybrid.numericScale > 1);
  assert.deepEqual({ evidence, ranking }, original);
  assert.deepEqual(hybrid.ranking.map(h => h.cause), ranking.map(h => h.cause));
  assert.ok(hybrid.ranking.every(h => h.score === h.numeric && Math.abs(h.score!) <= 1));
  assert.ok(!JSON.stringify(hybrid).includes('private data'));
});
