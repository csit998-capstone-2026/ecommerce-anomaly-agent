import test from 'node:test';
import assert from 'node:assert/strict';
import { runEndurance } from '../scripts/endurance.ts';

test('six sample uploads per round share a bounded store and old references expire', async () => {
  const summary = await runEndurance({ rounds: 5, intervalMs: 0 });
  assert.equal(summary.successes, 30);
  assert.equal(summary.distinctCases, 6);
  assert.equal(summary.expiredChecks, 10);
  assert.equal(summary.rounds.at(-1)?.retained, 20);
  assert.equal(summary.failures.length, 0);
});
