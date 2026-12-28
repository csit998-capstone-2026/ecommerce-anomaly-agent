import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cells, plan, execute, summarize, interval, quantile, measurePair, type Pair,
} from '../scripts/m1-timing.ts';

const by = (shape: string, fault: string, parallel = 3, scale = 1) =>
  cells().find(c => c.shape === shape && c.fault === fault && c.parallel === parallel && c.scale === scale)!;
const immediate = async (_ms: number) => {};

test('M1 timing: every cell sees six AB and six BA, with no order imbalance in a round', () => {
  const rows = plan();
  assert.equal(cells().length, 144);
  assert.equal(rows.length, 1728);
  assert.deepEqual(plan(), rows);
  for (const round of Map.groupBy(rows, r => r.round).values()) {
    assert.equal(round.filter(r => r.first === 'local').length, 72);
    assert.equal(new Set(round.map(r => r.cell.id)).size, 144);
  }
  const byCell = Map.groupBy(rows, r => r.cell.id);
  assert.equal(byCell.size, 144);
  for (const list of byCell.values()) {
    assert.equal(list.length, 12);
    for (let i = 1; i < list.length; i++) assert.notEqual(list[i].first, list[i - 1].first);
  }
});

test('M1 timing: failure and verdict injection run real callbacks with correct results on every factor', async () => {
  for (const cell of cells()) {
    const local = await execute(cell, 'local', immediate), full = await execute(cell, 'restart', immediate);
    assert.deepEqual(local.errors, [], cell.id);
    assert.deepEqual(full.errors, [], cell.id);
    assert.equal(local.status, full.status);
    assert.equal(local.status, cell.fault === 'permanent' ? 'exhausted' :
      cell.fault === 'forbidden' ? 'forbidden' : 'completed');
    assert.equal(local.rounds, full.rounds);
    assert.equal(local.rounds, ['twice', 'separate'].includes(cell.fault) ? 2 :
      ['none', 'forbidden'].includes(cell.fault) ? 0 : 1);
    assert.ok(local.peak <= cell.parallel && full.peak <= cell.parallel);
    if (cell.fault === 'none') {
      assert.equal(local.calls, full.calls);
      assert.equal(local.virtualMs, full.virtualMs);
    }
    if (cell.fault === 'leaf') assert.ok(local.calls < full.calls);
    if (cell.fault === 'stale' && cell.shape === 'chain') assert.equal(local.calls, full.calls);
  }
});

test('M1 timing: small real timer probe observes actual concurrency, waiting and failure propagation', async () => {
  const serial = await execute(by('reads', 'none', 1), 'local');
  const parallel = await execute(by('reads', 'middle'), 'local');
  assert.equal(serial.peak, 1);
  assert.equal(parallel.peak, 3);
  assert.deepEqual(parallel.errors, []);
  assert.ok(serial.wallMs > 50);
  assert.ok(parallel.wallMs > 40);
  assert.equal(parallel.failures, 1);
  const pair = await measurePair({ cell: by('chain', 'forbidden'), round: 0, first: 'restart' }, immediate);
  assert.equal(pair.restart.status, 'forbidden');
  assert.equal(pair.local.failures, 1);
  assert.equal(pair.first, 'restart');
});

test('M1 timing: paired time-block resampling and nearest rank use signed gains without trimming failures', async () => {
  assert.equal(quantile([1, 4, 2, 3], 0.5), 2);
  assert.equal(quantile([1, 4, 2, 3], 0.95), 4);
  const pairs: Pair[] = [];
  for (const item of plan().filter(p => p.cell.id === by('fan', 'middle').id)) {
    const pair = await measurePair(item, immediate);
    pair.local.wallMs = 90;
    pair.restart.wallMs = 100;
    pairs.push(pair);
  }
  assert.deepEqual(interval(pairs), [10, 10]);
  pairs[0]!.local.errors.push('simulated violation');
  const group = summarize(pairs);
  assert.equal(group.pairs, 12);
  assert.equal(group.invalidPairs, 1);
  assert.equal(group.local.p50, 90);
  assert.equal(group.restart.p95, 100);
  assert.equal(group.savingsPct, 10);
  pairs[0]!.local.wallMs = 240;
  assert.ok(interval(pairs)![0]! < 0);
  assert.equal(interval(pairs.slice(0, 3)), null);
});

// Compute the reference plan without calling the production scheduler or repair helpers.
// The four fixture graphs have distinct severities, so smaller topological indices run first.
test('M1 timing: an independent oracle reconstructs waves, attempts and virtual costs for all 288 schedules', async () => {
  const edges: Record<string, number[][]> = {
    chain: [[], [0], [1], [2], [3], [4]],
    fan: [[], [0], [0], [0], [0], [1, 2, 3, 4], [5]],
    reads: [[], [], [], [0, 1], [2], [3, 4], [5]],
    branches: [[], [], [0], [1], [2], [3], [4], [5], [6, 7]],
  };
  const base = [19, 22, 17, 24, 20, 18, 21, 23, 16];
  for (const cell of cells()) for (const method of ['local', 'restart'] as const) {
    const graph = edges[cell.shape]!;
    const end = graph.length - 1, mid = Math.floor(end / 2);
    const faults: Record<string, number[]> = {
      root: [0], middle: [mid], leaf: [end], twice: [mid, mid], separate: [mid, end],
      permanent: [mid, mid], forbidden: [mid], none: [], stale: [],
    };
    const pending = [...faults[cell.fault]!];
    const done = new Set<number>();
    const waves: string[] = [];
    let stale = cell.fault === 'stale';
    let virtualMs = 0;
    while (done.size !== graph.length) {
      const ready = graph.flatMap((parents, i) =>
        !done.has(i) && parents.every(parent => done.has(parent)) ? [i] : []).slice(0, cell.parallel);
      assert.ok(ready.length && waves.length < graph.length * 4);
      waves.push(ready.join(''));
      virtualMs += cell.scale * Math.max(...ready.map(i => base[i]!));
      const failed = pending.length && ready.includes(pending[0]!) ? pending.shift() : undefined;
      for (const i of ready) if (i !== failed) done.add(i);
      if (failed !== undefined) {
        if (!pending.length && ['forbidden', 'permanent'].includes(cell.fault)) break;
        if (method === 'restart') done.clear();
      }
      if (done.size === graph.length && stale) {
        stale = false;
        if (method === 'restart') done.clear();
        else {
          done.delete(0);
          for (const [i, parents] of graph.entries()) if (parents.some(p => !done.has(p))) done.delete(i);
        }
      }
    }
    const observed = await execute(cell, method, immediate);
    assert.deepEqual(observed.waves, waves, cell.id);
    assert.equal(observed.virtualMs, virtualMs, cell.id);
    assert.equal(observed.calls, waves.join('').length);
    assert.equal(observed.peak, Math.max(...waves.map(wave => wave.length)));
  }
});
