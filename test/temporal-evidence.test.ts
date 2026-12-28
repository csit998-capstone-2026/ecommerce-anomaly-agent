import assert from 'node:assert/strict';
import test from 'node:test';
import { rankCauses } from '../src/algorithms/ranking.ts';
import { makeFixture } from '../src/data/fixtures.ts';
import type { Metric } from '../src/domain/contracts.ts';

test('every late-event comparison cites the event, its sales baseline and observed onset', () => {
  const { diagnosisCase, observations } = makeFixture('mixed', 0);
  const salesOnset = diagnosisCase.anomalyWindow.start;
  const eventDay = '2026-09-10';
  const before: Record<Metric, number> = {
    units_sold: 20, paid_orders: 10, visitors: 100, stock_on_hand: 20, price: 10, promotion_active: 1,
  };
  const after = { ...before, paid_orders: 1, visitors: 50, stock_on_hand: 0, price: 15, promotion_active: 0 };
  const rows = observations.map(row => ({ ...row, value: row.metric === 'units_sold' && row.observedDate >= salesOnset
    ? 8 : (row.observedDate < eventDay ? before : after)[row.metric] }));
  const byId = new Map(rows.map(row => [row.observationId, row]));
  const { evidence } = rankCauses(diagnosisCase, rows);
  for (const [event, metric] of [
    ['缺货记录', 'stock_on_hand'], ['流量下降', 'visitors'], ['转化率下降', 'paid_orders'],
    ['涨价', 'price'], ['促销结束', 'promotion_active'],
  ] as const) {
    const comparison = evidence.find(e => e.explanation.startsWith(`${event}晚于销量开始下降`));
    assert.ok(comparison, event);
    const cited = comparison.observationIds.map(id => byId.get(id)!);
    assert.ok(cited.some(r => r.metric === metric && r.observedDate === eventDay), event);
    assert.ok(cited.some(r => r.metric === 'units_sold' && r.observedDate === salesOnset), `${event}: sales onset`);
    assert.ok(cited.some(r => r.metric === 'units_sold' && r.observedDate <= diagnosisCase.baselineWindow.end),
      `${event}: sales baseline`);
  }
});
