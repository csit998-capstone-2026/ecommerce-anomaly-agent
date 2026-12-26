import assert from 'node:assert/strict';
import test from 'node:test';
import type { Metric } from '../src/domain/contracts.ts';
import { createJsonReadOnlyTools, type BusinessDataset } from '../src/data/json-tools.ts';
import {
  confirmationData, fingerprints, scenarios, decisionFor, summarize,
  type Label, type Decision, type Prediction,
} from '../scripts/confirmation.ts';

// Recorded from generation only, before the first call to any prediction method.
const { inputs, labels } = confirmationData();
const cases = labels.map((label, i) => ({ label, input: inputs[i]! }));
test('confirmation fingerprints, independent units and the four abstention mechanisms are frozen', () => {
  assert.deepEqual(fingerprints({ inputs, labels }), {
    inputs: '5e39069c16adec37c11a171e0b6d25f8969ccbd0633d97d35a414200e1ffe8e5',
    labels: '010af5980f0e3a44262e747c990082751b35c1360eca94559c9d653bfacd35d3',
  });
  assert.equal(inputs.length, 24 * 12);
  assert.equal(new Set(inputs.map(d => d.diagnosisCase.caseId)).size, 288);
  assert.equal(new Set(inputs.map(d => d.diagnosisCase.skuId)).size, 24);
  assert.equal(labels.filter(x => x.primary === 'defer').length, 96);
  assert.equal(labels.filter(x => x.secondary === 'stockout').length, 48);
  for (let i = 1; i <= 24; i++) {
    const group = cases.filter(c => c.label.profile === i);
    assert.deepEqual(group.map(c => c.label.scenario).sort(), scenarios);
    assert.equal(new Set(group.map(c => c.input.diagnosisCase.skuId)).size, 1);
    assert.deepEqual(group.filter(c => c.label.primary === 'defer').map(c => c.label.scenario).sort(), ['H','I','J','L']);
  }
});

test('each input is a valid public-tool snapshot without hidden scenario facts', () => {
  for (const { label, input } of cases) {
    assert.equal(label.caseId, input.diagnosisCase.caseId);
    assert.equal(input.synthetic, true);
    assert.deepEqual(Object.keys(input).sort(), ['diagnosisCase','observations','provenance','synthetic']);
    assert.doesNotMatch(JSON.stringify(input), /"scenario"|"profile"|"primary"|"secondary"|"dayD"|"dayL"|"restore"/);
    assert.match(label.caseId, /^obs-[0-9a-f]{16}$/);
    createJsonReadOnlyTools(input); // contract validation, no inference
    for (const row of input.observations) {
      assert.equal(row.status === 'ok', row.value !== null);
      assert.equal(row.source, 'daily-' + row.metric);
    }
  }
});

function businessTable(input: BusinessDataset) {
  const byDay = new Map<string, Partial<Record<Metric, number | null>>>();
  for (const row of input.observations) {
    const day = byDay.get(row.observedDate) ?? {};
    day[row.metric] = row.value;
    byDay.set(row.observedDate, day);
  }
  return byDay;
}
type Table = ReturnType<typeof businessTable>;
function measurement(table: Table, day: string, metric: 'visits' | 'rate' | 'basket') {
  const row = table.get(day)!;
  if (metric === 'visits') return row.visitors ?? null;
  if (metric === 'rate') return row.paid_orders != null && row.visitors ? row.paid_orders / row.visitors : null;
  return row.units_sold != null && row.paid_orders ? row.units_sold / row.paid_orders : null;
}
function checkEvent(table: Table, label: Label, baselineEnd: string) {
  const { dayD, dayL, restore, scenario } = label;
  const prior = [...table.keys()].filter(day => day <= baselineEnd &&
    new Date(day).getUTCDay() === new Date(dayD).getUTCDay());
  const check = (metric: 'visits' | 'rate' | 'basket', down: boolean) => {
    const observed = measurement(table, dayD, metric);
    const base = prior.map(day => measurement(table, day, metric)).filter(v => v !== null);
    assert.ok(observed !== null && base.length);
    const ratio = observed / (base.reduce((a,b) => a+b,0) / base.length);
    assert.ok(down ? ratio < 0.85 : ratio >= 0.85 && ratio <= 1.15,
      [label.caseId, metric, ratio].join(' '));
  };
  if (scenario !== 'L') {
    check('visits', 'AGJ'.includes(scenario));
    check('rate', 'BCDFJK'.includes(scenario));
    check('basket', scenario === 'H');
  } else {
    for (const [day, row] of table) if (day >= dayD) {
      assert.equal(row.visitors, null);
      assert.equal(row.paid_orders, null);
      assert.ok(row.units_sold! > 0 && row.stock_on_hand! > 0);
    }
  }
  const previous = new Date(Date.parse(dayD) - 86400000).toISOString().slice(0, 10);
  const reference = table.get(baselineEnd)!;
  if (scenario === 'B') assert.ok(table.get(previous)!.price! > reference.price!);
  if (scenario === 'C') {
    const flags = [...table].filter(([day, r]) => day < previous && r.promotion_active !== null);
    assert.ok(flags.length && flags.every(([,r]) => r.promotion_active === 1));
    assert.equal(table.get(previous)!.promotion_active, 0);
  }
  if (scenario === 'K') {
    assert.equal(table.get(dayD)!.price, reference.price);
    assert.ok(table.get(dayL)!.price! > reference.price!);
  }
  if ('EFGI'.includes(scenario)) {
    for (const [day, row] of table) if (day >= dayL && day < restore) {
      assert.equal(row.units_sold, 0);
      assert.equal(row.paid_orders, 0);
      assert.equal(row.stock_on_hand, scenario === 'I' ? null : 0);
    }
    assert.ok(table.get(restore)!.units_sold! > 0 && table.get(restore)!.stock_on_hand! > 0);
  }
}

test('observable onset, unchanged factors and the recovery day agree with the design', () => {
  for (const { input, label } of cases) {
    checkEvent(businessTable(input), label, input.diagnosisCase.baselineWindow.end);
  }
});

test('paired blackouts change only the masked measurements', () => {
  for (const { input, label } of cases.filter(c => 'IL'.includes(c.label.scenario))) {
    const stock = label.scenario === 'I';
    const twin = cases.find(c => c.label.profile === label.profile && c.label.scenario === (stock ? 'E' : 'A'))!;
    for (const [i, row] of input.observations.entries()) {
      const original = twin.input.observations[i]!;
      const masked = stock
        ? row.metric === 'stock_on_hand' && row.observedDate >= label.dayL && row.observedDate < label.restore
        : ['paid_orders','visitors'].includes(row.metric) && row.observedDate >= label.dayD;
      assert.equal(row.observedDate, original.observedDate);
      assert.equal(row.metric, original.metric);
      assert.equal(row.status, masked ? 'error' : original.status);
      assert.equal(row.value, masked ? null : original.value);
    }
  }
});

test('a candidate without a verified result abstains even when the top cause is right', () => {
  assert.equal(decisionFor('needs_data', 'stockout'), 'defer');
  assert.equal(decisionFor('insufficient', 'traffic_decline'), 'defer');
  assert.equal(decisionFor('contradicted', 'conversion_decline'), 'defer');
  assert.equal(decisionFor('supported', 'traffic_decline'), 'traffic_decline');
});

test('synthetic scoring checks decisions, errors, pairing, read costs and both predeclared gates', () => {
  const fake = (decision: Decision, reads: Metric[]): Prediction => ({
    decision, reads, status: decision === 'defer' ? 'insufficient' : 'supported',
    reason: 'scoring test', initial: null, later: null,
  });
  const rows = labels.map(label => {
    const reads: Metric[] = ['units_sold','visitors'];
    return {
      label, default: fake(label.primary, reads),
      base: fake(label.scenario === 'J' ? 'traffic_decline' : 'defer', reads),
      fixed: fake(label.primary, [...reads,'stock_on_hand']),
    };
  });
  const report = summarize(rows);
  assert.equal(report.methods.default.correct, 288);
  assert.equal(report.methods.base.correct, 72);
  assert.equal(report.methods.base.wrongStrong, 24);
  assert.equal(report.methods.base.unnecessaryDeferral, 192);
  assert.equal(report.methods.base.relaxedCorrect, 96);
  assert.equal(report.methods.default.laterCorrect, 0);
  assert.equal(report.methods.fixed.totalReads, 864);
  assert.equal(report.matched['A/L'].default, 24);
  assert.equal(report.matched['E/I'].base, 0);
  assert.deepEqual(report.defaultMinusBase.correctDelta.interval, [0.75, 0.75]);
  assert.deepEqual(report.defaultMinusFixed.readDelta.interval, [-1,-1]);
  assert.equal(report.defaultMinusBase.passes, true);
  assert.equal(report.defaultMinusFixed.passes, true);
  const tied = summarize(rows.map(row => ({ ...row, fixed: row.default, base: row.default })));
  assert.equal(tied.defaultMinusBase.passes, false);
  assert.equal(tied.defaultMinusFixed.passes, false);
});
