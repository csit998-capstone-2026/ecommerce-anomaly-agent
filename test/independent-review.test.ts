import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLedgers, runReview, score } from '../eval/independent-review.ts';

test('review ledgers have paired exposure controls and label-free adapter rows', () => {
  const ledgers = buildLedgers();
  assert.equal(ledgers.length, 120);
  assert.equal(new Set(ledgers.map(l => l.scope.caseId)).size, 120);
  for (let k = 0; k < 12; k++) {
    const set = ledgers.filter(l => l.template === k);
    assert.equal(set.length, 10);
    for (const row of set) {
      assert.match(row.scope.caseId, /^ref-[0-9a-f]{14}$/);
      for (const item of row.rows) {
        assert.ok(!('family' in item || 'expected' in item || 'template' in item));
        assert.equal(item.caseId, row.scope.caseId);
        assert.ok(item.value === null || item.value >= 0);
      }
    }
    function records(key: string) {
      return set.find(row => row.family === key)!.rows.map(({ caseId, ...item }) => item);
    }
    for (const [left, right, changes] of [['A', 'B', 3], ['C', 'D', 1]] as const) {
      const a = records(left), b = records(right);
      const differences = a.filter((item, i) => item.value !== b[i].value);
      assert.equal(differences.length, changes);
      assert.ok(differences.every(item => item.metric === 'stock_on_hand' && item.value === null));
    }
    const weekend = records('F');
    for (const item of weekend.slice(-24)) {
      const matched = weekend.slice(0, -24).filter(r => r.metric === item.metric &&
        new Date(r.observedDate).getUTCDay() === new Date(item.observedDate).getUTCDay());
      assert.ok(matched.length >= 2 && matched.every(r => r.value === item.value));
    }
    const g = records('G'), h = records('H');
    assert.deepEqual(g.filter((r, i) => r.value !== h[i].value).map(r => r.metric).sort(), ['paid_orders', 'units_sold']);
  }
});

test('review separates conservative and descriptive criteria and explicit order', () => {
  const conversion = { status: 'supported', top: 'conversion_decline', initial: null, later: null } as const;
  const ordered = { ...conversion, initial: 'conversion_decline', later: 'stockout' } as const;
  assert.equal(score('G', conversion).ordered, false);
  assert.equal(score('G', ordered).ordered, true);
  assert.equal(score('I', conversion).wrongStrong, true);
  assert.equal(score('I', conversion).descriptive, true);
  assert.equal(score('I', ordered).descriptive, false);
  assert.equal(score('A', conversion).descriptive, false);
  assert.equal(score('C', { ...conversion, status: 'insufficient' }).falseAbstention, true);
  assert.equal(score('C', { ...conversion, status: 'insufficient' }).descriptive, true);
});

test('review records every run, counts actual reads, reports regressions and never assumes an effect', async () => {
  const r = await runReview();
  // Recorded before running the two Agent variants. No accuracy is pinned.
  assert.equal(r.provenance.inputsSha256, 'a5e3d5f725692c0540c279cebd433dcc0334a7853061a2602aececd025e96e4e');
  assert.equal(r.provenance.planSha256, 'ca0ff55ee6c6c9103f5228de81dc56ee677e2a2283afd723320117694074a3ff');
  assert.deepEqual(r.controls.off, { availability: false, weekday: false, phase: false });
  assert.deepEqual(r.controls.on, { availability: true, weekday: true, phase: true });
  assert.equal(r.cases.length, 120);
  assert.equal(r.byFamily.length, 10);
  assert.equal(r.paired.wins + r.paired.losses + r.paired.ties, 120);
  for (const m of ['off', 'on'] as const) {
    const stats = r.summary[m];
    assert.equal(stats.cases, 120);
    assert.equal(stats.supportable, 72);
    assert.equal(stats.deferCases, 48);
    assert.equal(stats.correct + stats.falseAbstentions + stats.wrongStrong + stats.errors, 120);
    assert.equal(stats.errors, 0);
    assert.equal(stats.queries, r.cases.reduce((sum, row) => sum + row[m].queries.length, 0));
    assert.equal(stats.correct, r.byFamily.reduce((sum, row) => sum + row[m].correct, 0));
    assert.ok(r.cases.every(row => row[m].queries.length >= 2 && row[m].queries.length <= 6));
  }
  assert.equal(r.paired.wins - r.paired.losses, r.summary.on.correct - r.summary.off.correct);
  assert.equal(r.paired.newWrongStrong.length, r.cases.filter(c => c.on.wrongStrong && !c.off.wrongStrong).length);
});
