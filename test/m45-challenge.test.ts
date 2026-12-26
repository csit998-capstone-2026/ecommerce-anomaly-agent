import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chronologicalPair, loadFrozenCommerce, runChallenge, supportedCandidates } from '../eval/m45-challenge.ts';
import { evaluateExternal } from '../eval/external.ts';

const frozen = fileURLToPath(new URL('../data/mock-v1/files/', import.meta.url));

test('mixed order follows onset dates, never label order, and excludes same-day ties', () => {
  const dates = { stockout: '2025-05-10', traffic_decline: '2025-05-08' };
  for (const causes of [['stockout','traffic_decline'], ['traffic_decline','stockout']] as const) {
    assert.deepEqual(chronologicalPair(causes, dates), ['traffic_decline', 'stockout']);
    assert.equal(chronologicalPair(causes, { ...dates, stockout: '2025-05-08' }), null);
    assert.throws(() => chronologicalPair(causes, { stockout: '2025-05-08' }), /onset/i);
    assert.throws(() => chronologicalPair(causes, { ...dates, stockout: '2025-02-31' }), /onset/i);
  }
});

test('Top-2 cannot silently count a nonpositive net score or a candidate without support as positive', () => {
  assert.deepEqual(supportedCandidates([
    { cause: 'stockout', score: 1, supportEvidenceIds: ['ev1'] },
    { cause: 'traffic_decline', score: -0.5, supportEvidenceIds: ['ev2'] },
    { cause: 'conversion_decline', score: 0, supportEvidenceIds: ['ev3'] },
    { cause: 'price_or_promotion_change', score: 0.4, supportEvidenceIds: [] },
  ]), ['stockout']);
});

test('challenge refuses a changed annotation file even when business data and labels are intact', async t => {
  const dir = await mkdtemp(join(tmpdir(), '998-m45-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'evaluation'));
  for (const file of ['manifest.json', 'evaluation/commerce.inputs.json','evaluation/commerce.labels.json']) {
    await writeFile(join(dir, file), await readFile(join(frozen, file)));
  }
  await writeFile(join(dir, 'evaluation/commerce.annotations.json'), '[]');
  await assert.rejects(loadFrozenCommerce(dir), /commerce.annotations.json/);
});

test('scoring pairs by case ID and agrees with the original scorer on the unchanged methods', async () => {
  const { inputs, labels, annotations } = await loadFrozenCommerce(frozen);
  const original = await evaluateExternal(inputs, labels);
  const result = await runChallenge(inputs, labels.toReversed(), annotations.toReversed());
  assert.equal(result.caseCount, 72);
  assert.equal(result.counts.single, 48);
  assert.equal(result.counts.mixed, 12);
  assert.equal(result.counts.orderedMixed, 12);
  assert.equal(result.counts.insufficient, 12);
  assert.equal(result.module4.full.singleTop1, original.module4.singleTop1.full);
  assert.equal(result.module4.full.mixedTop2, original.module4.mixedTop2.full);
  assert.equal(result.module4.fixed.mixedTop2, original.module4.mixedTop2.baseline);
  assert.ok(result.module4.positiveOnly.mixedTop2 <= result.module4.full.mixedTop2);
  assert.ok(result.module4.full.bothOrdered <= result.module4.full.mixedFirst);
  assert.ok(result.module4.full.bothOrdered <= result.module4.full.bothFound);
  for (const [name, key] of [['fixed','baseline'], ['targeted','full']] as const) {
    const stats = result.module5[name];
    assert.equal(stats.correct, original.module5.correct[key]);
    assert.equal(stats.unsafe, original.module5.unsafe[key]);
    assert.equal(stats.queries, original.module5.queries[key]);
  }
  for (const [method, totals] of Object.entries(result.module5)) {
    assert.equal(totals.correct + totals.unsafe + totals.falseAbstentions, 72, method);
    assert.equal(totals.queriesOnSupportedLabels + totals.queriesOnInsufficientLabels, totals.queries, method);
    assert.equal(totals.failedCaseIds.length, 72 - totals.correct, method);
  }
  for (const pair of Object.values(result.pairedQueries)) {
    assert.equal(pair.fewer + pair.same + pair.more, 72);
    const byFamily = Object.values(pair.byFamily);
    assert.equal(byFamily.length, 19);
    assert.equal(byFamily.reduce((sum, group) => sum + group.cases, 0), 72);
    assert.equal(byFamily.reduce((sum, group) => sum + group.difference, 0), pair.totalDifference);
    const totals = byFamily.map(group => pair.totalDifference - group.difference);
    assert.deepEqual(pair.excludingOneFamilyRange, [Math.min(...totals), Math.max(...totals)]);
  }
  const late = result.cases.find(row => row.caseId === 'c-2292d37c3aea568f')!;
  assert.deepEqual(late.orderedCauses, ['price_or_promotion_change', 'stockout']);
  assert.deepEqual(late.ranking.upstreamFirst, ['stockout', 'price_or_promotion_change']);
  assert.deepEqual(late.ranking.onsetThenPriority, ['price_or_promotion_change', 'stockout']);
  for (const row of result.cases) {
    for (const decision of Object.values(row.decisions)) {
      assert.ok(decision.queries >= 2 && decision.queries <= result.maxQueries);
      if (!decision.metrics) continue;
      assert.deepEqual(decision.metrics.slice(0,2), ['units_sold','visitors']);
      assert.equal(decision.queries, decision.metrics.length);
      for (const metric of new Set(decision.metrics)) {
        assert.ok(decision.metrics.filter(m => m === metric).length <= 2);
      }
    }
    if (row.family === 'archived-ledger-only' || row.family === 'two-sales-ledgers-disagree') {
      for (const method of ['fixedSalesRetry', 'fixedSalesGate', 'targeted'] as const) {
        assert.deepEqual(row.decisions[method].metrics, ['units_sold', 'visitors', 'units_sold']);
        assert.equal(row.decisions[method].status, 'insufficient');
      }
    }
  }
});

test('annotation mismatch is rejected and changing only timing labels cannot change predictions', async () => {
  const data = await loadFrozenCommerce(frozen);
  const annotation = data.annotations.find(a => a.family === 'coupon-ends-and-deliveries-slip')!;
  const sample = data.inputs.find(d => d.diagnosisCase.caseId === annotation.caseId)!;
  const label = data.labels.find(l => l.caseId === annotation.caseId)!;
  const run = (a: typeof annotation[]) => runChallenge([sample], [label], a);
  await assert.rejects(run([{...annotation, caseId:'other'}]), /annotation/i);
  await assert.rejects(run([annotation, annotation]), /annotation/i);
  const a = await run([annotation]);
  assert.equal(a.pairedQueries.fixedSalesGate.excludingOneFamilyRange, null);
  const b = await run([{...annotation, causeOnsetDays: {
    stockout: annotation.causeOnsetDays.price_or_promotion_change,
    price_or_promotion_change: annotation.causeOnsetDays.stockout,
  }}]);
  assert.deepEqual(a.cases[0]!.ranking, b.cases[0]!.ranking);
  assert.deepEqual(a.cases[0]!.decisions, b.cases[0]!.decisions);
  assert.notEqual(a.module4.onsetThenPriority.mixedFirst, b.module4.onsetThenPriority.mixedFirst);
});
