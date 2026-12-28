import assert from 'node:assert/strict';
import test from 'node:test';
import { generateCommerceData } from '../scripts/generate-commerce-data.ts';
import { validateBusinessDataset } from '../src/data/json-tools.ts';

const seed = 20261202;

test('mock business records have balanced classes, distinct split scenarios and no scoring fields in inputs', () => {
  const seenIds = new Set<string>();
  const seenFamilies = new Set<string>();
  for (const [split, perClass] of [['development', 4], ['evaluation', 12]] as const) {
    const { datasets, labels, annotations } = generateCommerceData(seed, split);
    assert.equal(datasets.length, perClass * 6);
    const classes = new Map<string, number>();
    for (let i = 0; i < datasets.length; i++) {
      const dataset = validateBusinessDataset(datasets[i]);
      const id = dataset.diagnosisCase.caseId;
      assert.equal(dataset.synthetic, true);
      assert.equal(seenIds.has(id), false);
      seenIds.add(id);
      const label = labels[i]!;
      const design = annotations[i]!;
      assert.equal(label.caseId, id);
      assert.equal(design.caseId, id);
      assert.equal(label.decisionSupported, design.stratum !== 'insufficient');
      assert.equal(label.causes.length, design.stratum === 'insufficient' ? 0 : design.stratum === 'mixed' ? 2 : 1);
      assert.equal(new Set(label.causes).size, label.causes.length);
      classes.set(design.stratum, (classes.get(design.stratum) ?? 0) + 1);
      if (split === 'development') seenFamilies.add(design.family);
      else assert.ok(!seenFamilies.has(design.family));
      const wire = JSON.stringify(dataset);
      assert.doesNotMatch(wire, /stockout|traffic_decline|conversion_decline|price_or_promotion_change|decisionSupported|causeOnsetDays|expectedGaps/);
    }
    assert.equal(classes.size, 6);
    assert.ok([...classes.values()].every(count => count === perClass));
  }
});

test('generation replays exactly and changing the seed changes observed numeric series', () => {
  const a = generateCommerceData(seed, 'development');
  assert.deepEqual(generateCommerceData(seed, 'development'), a);
  const b = generateCommerceData(seed + 1, 'development');
  const firstProfile = a.annotations[0]!.family;
  const other = b.annotations.findIndex(row => row.family === firstProfile);
  assert.ok(other >= 0);
  assert.notDeepEqual(a.datasets[0]!.observations.map(row => row.value),
    b.datasets[other]!.observations.map(row => row.value));
});

test('observable supported scenarios have an actual sales decline, contain plausible counts and cover evidence gaps', () => {
  const corpus = generateCommerceData(seed, 'evaluation');
  const seenGaps = new Set<string>();
  for (const [i, data] of corpus.datasets.entries()) {
    const { anomalyWindow, baselineWindow } = data.diagnosisCase;
    const label = corpus.labels[i]!;
    const caseNotes = corpus.annotations[i]!;
    caseNotes.expectedGaps.forEach(gap => seenGaps.add(gap));
    if (!label.decisionSupported) continue;
    const values = (start: string, end: string) => data.observations
      .filter(r => r.metric === 'units_sold' && r.observedDate >= start && r.observedDate <= end)
      .map(r => Number(r.value));
    const mean = (v: number[]) => v.reduce((sum, x) => sum + x, 0) / v.length;
    const salesRatio = mean(values(anomalyWindow.start, anomalyWindow.end)) /
      mean(values(baselineWindow.start, baselineWindow.end));
    assert.ok(salesRatio < 0.90, caseNotes.family + ' exceeds 90% of reference volume');
    const byDay = new Map<string, Record<string, number>>();
    for (const obs of data.observations) {
      const day = byDay.get(obs.observedDate) ?? {};
      day[obs.metric] = obs.value!;
      byDay.set(obs.observedDate, day);
    }
    for (const day of byDay.values()) {
      assert.ok(day.paid_orders <= day.visitors && day.units_sold >= day.paid_orders);
      if (day.stock_on_hand === 0) assert.equal(day.units_sold, 0);
    }
  }
  for (const gap of ['sales_source_conflict', 'sparse_sales', 'outdated_sales', 'no_material_decline']) {
    assert.ok(seenGaps.has(gap), gap);
  }
});

test('a second reporting source and an active baseline promotion also occur in ordinary supported cases', () => {
  const { datasets, annotations } = generateCommerceData(seed, 'evaluation');
  const ordinary = datasets.filter((_, i) => ['stockout', 'traffic_decline', 'conversion_decline'].includes(annotations[i]!.stratum));
  assert.ok(ordinary.some(data => data.observations.some(row => row.metric === 'promotion_active' &&
    row.observedDate <= data.diagnosisCase.baselineWindow.end && row.value === 1)));
  for (const data of ordinary) {
    const secondary = data.observations.filter(row => row.source === 'export-B');
    assert.ok(secondary.length);
    for (const row of secondary) assert.ok(data.observations.some(primary => primary.source === 'export-A' &&
      primary.observedDate === row.observedDate && primary.metric === row.metric && primary.value === row.value));
  }
});
