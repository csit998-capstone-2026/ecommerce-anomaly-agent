import assert from 'node:assert/strict';
import test from 'node:test';
import { validateBusinessDataset } from '../src/data/json-tools.ts';
import { generateScenarios, grade, runScenarioShift } from '../eval/scenario-shift.ts';

test('scenario-shift: all paired worlds, scripted interventions and exposure labels are fixed', () => {
  const cases = generateScenarios();
  assert.equal(cases.length, 480);
  assert.equal(new Set(cases.map(c => c.dataset.diagnosisCase.caseId)).size, 480);
  assert.equal(cases.filter(c => c.reference.kind === 'single').length, 140);
  assert.equal(cases.filter(c => c.reference.kind === 'ordered').length, 120);
  assert.equal(cases.filter(c => c.reference.kind === 'tied').length, 20);
  assert.equal(cases.filter(c => c.reference.kind === 'defer').length, 200);
  for (let block = 0; block < 20; block++) {
    const rows = cases.filter(c => c.block === block);
    assert.deepEqual(rows.map(r => r.story), Array.from({ length: 24 }, (_, i) => i + 1));
    for (const row of rows) {
      assert.ok(validateBusinessDataset(row.dataset));
      assert.deepEqual(Object.keys(row.dataset).sort(), ['diagnosisCase', 'observations', 'synthetic']);
      assert.match(row.dataset.diagnosisCase.caseId, /^case-[a-f0-9]{14}$/);
      for (const intervention of row.reference.events) {
        if (intervention.name === 'displayOnly') assert.equal(intervention.unitsRestored, 0);
        else assert.ok(intervention.unitsRestored > 0, JSON.stringify(intervention));
      }
      if (row.reference.kind === 'ordered') {
        assert.ok(row.reference.events[0].day < row.reference.events[1].day);
      }
    }
    const sales = (story: number) => rows[story - 1].dataset.observations
      .filter(item => item.metric === 'units_sold').map(item => item.value);
    const n = block % 2 ? 14 : 7;
    assert.deepEqual(sales(15).slice(0, n), sales(15).slice(n));
    assert.deepEqual(sales(17), sales(19), 'a display-only price change must not change actual purchases');
    assert.ok(sales(5).slice(0, n).every(v => v! > 0));
    assert.ok(sales(5).slice(-1)[0] === 0);
    assert.ok(sales(20).slice(n).every(v => v === null));
    assert.equal(sales(7).length, n * 2 * 5 / 7);
    assert.deepEqual(sales(1).slice(0, n), sales(16).slice(0, n), 'paired channel worlds must share baseline noise');
  }
});

test('scenario-shift: scoring distinguishes a ranked lead, an issued claim and a supported two-stage explanation', () => {
  const cases = generateScenarios();
  const ref = (id: number) => cases[id - 1].reference;
  const claim = { status: 'supported', top: ['traffic_decline', 'stockout'], initial: null, later: null } as const;
  const rankedOnly = grade(ref(10), { ...claim, status: 'insufficient' });
  assert.equal(rankedOnly.firstHit, true);
  assert.equal(rankedOnly.correct, false);
  assert.equal(rankedOnly.falseAbstention, true);
  assert.equal(grade(ref(10), claim).correct, true);
  assert.equal(grade(ref(10), claim).orderedHit, false);
  assert.equal(grade(ref(10), { ...claim, initial: 'traffic_decline', later: 'stockout' }).orderedHit, true);
  assert.equal(grade(ref(13), { ...claim, initial: 'traffic_decline', later: 'stockout' }).wrongStrong, true);
  assert.equal(grade(ref(14), claim).correct, true);
  assert.equal(grade(ref(18), claim).wrongStrong, true);
  assert.equal(grade(ref(18), { ...claim, status: 'insufficient' }).correct, true);
  assert.equal(grade(ref(21), { ...claim, top: ['conversion_decline'] }).correct, false);
  assert.equal(grade(ref(21), { ...claim, top: ['conversion_decline'] }).proxyCorrect, true);
});

test('scenario-shift: compare all methods on identical inputs with no exclusions or frozen performance expectations', async () => {
  const result = await runScenarioShift();
  // Frozen after standalone generator checks and before running any comparator.
  assert.equal(result.provenance.inputSha256, '53253dc6d82126d3cf780e579fbca24d83bc5d37e3e1fca27c82ea9abd36507a');
  assert.equal(result.provenance.referenceSha256, '6b11b457352aca6bfea8d60e16705fa6829437da96e07518850524ae82f5562c');
  assert.equal(result.provenance.specSha256, '35e7178c14896bf4f6ddb1c18ae2fdc2a8c8580ac9bf5bfef412626eb4947d9e');
  assert.equal(result.cases.length, 480);
  assert.equal(result.byStory.length, 24);
  assert.equal(result.summary.blocks, 20);
  assert.equal(result.comparisons.noOnset.delayedOffer.cases, 40);
  for (const method of ['default', 'noOnset', 'fixed', 'all'] as const) {
    const summary = result.summary.methods[method];
    assert.equal(summary.cases, 480);
    assert.equal(summary.correct + summary.wrongStrong + summary.falseAbstentions, 480);
    assert.equal(summary.singleCases, 140);
    assert.equal(summary.orderedCases, 120);
    assert.equal(summary.dualLabels, 280);
    assert.equal(summary.deferCases, 200);
    assert.equal(result.byStory.reduce((s, row) => s + row.methods[method].correct, 0), summary.correct);
    assert.equal(result.byStory.reduce((s, row) => s + row.methods[method].queries, 0), summary.queries);
    for (const c of result.cases) {
      const queries = c.predictions[method].queries;
      assert.ok(queries.length >= 2 && queries.length <= 6);
      assert.deepEqual(queries.slice(0, 2).sort(), ['units_sold', 'visitors']);
      if (method === 'all') assert.equal(new Set(queries).size, 6);
    }
  }
  for (const { all } of Object.values(result.comparisons)) {
    assert.equal(all.wins + all.losses + all.ties, 480);
    assert.ok(all.correctPp.lo <= all.correctPp.hi);
  }
  assert.equal(result.summary.methods.all.singleHits, result.rankingAblations.full.singleHits);
});
