import assert from 'node:assert/strict';
import { once } from 'node:events';
import {hash} from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { createAppServer } from '../src/server.ts';
import { sourceSnapshot } from '../eval/source-snapshot.ts';

type Options = { rounds: number; intervalMs: number; record?: string };
type Round = { at: string; round: number; elapsedMs: number; retained: number; rssMiB: number; heapMiB: number };
const round2 = (n: number) => Math.round(100 * n) / 100;

type Versioned={runId:string;inputVersion:string};
export function stableReplay(runId:string,version:string,report:Versioned,reply:Versioned){
  assert.ok(typeof runId==='string'&&runId.length&&/^[0-9a-f]{64}$/.test(version));
  const {runId:reportId,...business}=report;
  const {runId:replyId,...answer}=reply;
  assert.equal(reportId,runId);
  assert.equal(replyId,runId);
  assert.equal(business.inputVersion,version);
  assert.equal(answer.inputVersion,version);
  return hash('sha256',JSON.stringify([business,answer]));
}

/** One isolated in-memory service, no store credentials and no external traffic. */
export async function runEndurance({ rounds, intervalMs, record }: Options) {
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10000 ||
      !Number.isInteger(intervalMs) || intervalMs < 0 || intervalMs > 3600000) throw Error('Invalid run limits');
  const server = createAppServer();
  const benchmark = {
    synthetic: true, scope: 'six bundled development inputs replayed against one local HTTP process',
    node: process.version, startedAt: new Date().toISOString(), intervalMs, plannedRounds: rounds,
    initialSourceSha256: (await sourceSnapshot()).sourceSha256,
    successes: 0, distinctCases: 0, expiredChecks: 0,
    failures: [] as { round: number; id: string; message: string }[], rounds: [] as Round[],
  };
  const snapshots = new Map<string, string>();
  const live = new Set<string>();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  async function request(path: string, payload?: unknown, expected = 200) {
    const res = await fetch(origin + path, {
      signal: AbortSignal.timeout(10000),
      ...(payload ? { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload) } : {}),
    });
    const json = await res.json();
    assert.equal(res.status, expected, path + ' HTTP ' + res.status);
    return json;
  }
  async function runOne(sample: string) {
    const data = await request('/api/datasets/samples/' + sample);
    assert.equal(data.synthetic, true);
    const preflight=await request('/api/datasets/validate', data);
    assert.equal(preflight.valid,true);
    const receipt = await request('/api/runs', data, 202);
    assert.equal(receipt.inputVersion,preflight.inputVersion);
    assert.ok(!live.has(receipt.runId));
    live.add(receipt.runId);
    for (let i = 0; i < 80; i++) {
      const item = await request(receipt.statusUrl);
      if (['running','queued'].includes(item.status)) { await delay(25); continue; }
      assert.equal(item.status, 'completed');
      assert.equal(item.runId,receipt.runId);
      assert.equal(item.inputVersion,preflight.inputVersion);
      const report = await request(receipt.statusUrl + '/report');
      assert.deepEqual(report, item.report);
      assert.deepEqual(report.diagnosisCase, data.diagnosisCase);
      assert.deepEqual(report.salesSummary, item.dashboard.run.salesSummary);
      assert.equal(report.synthetic, true);
      assert.ok(report.context.estimatedTokens <= report.contextBudgetTokens);
      const refs = new Set(report.context.items.map((e: { id: string }) => e.id));
      const reply = await request('/api/assistant/messages', { runId: receipt.runId, message: '主要证据有哪些？' });
      assert.ok(reply.referenceIds.every((id: string) => refs.has(id)));
      const stable=stableReplay(receipt.runId,preflight.inputVersion,report,reply);
      if (snapshots.has(sample)) assert.equal(stable, snapshots.get(sample), 'Result drift for sample ' + sample);
      snapshots.set(sample, stable);
      benchmark.successes++;
      return;
    }
    throw new Error('Polling deadline exceeded');
  }
  const start = performance.now();
  try {
    for (let i = 0; i < rounds; i++) {
      const wait = start + i * intervalMs - performance.now();
      if (wait > 0) await delay(wait);
      const begin = performance.now();
      const at = new Date().toISOString();
      const ids = Array.from({length: 6}, (_, k) => '0' + (1 + (k + i) % 6));
      const outcomes = await Promise.allSettled(ids.map(runOne));
      outcomes.forEach((o, k) => {
        if (o.status === 'rejected') benchmark.failures.push({round: i + 1, id: ids[k], message: String(o.reason).slice(0,220)});
      });
      let retained = -1;
      try {
        const history = await request('/api/runs');
        retained = history.count;
        assert.equal(history.maxRecords, 20);
        assert.equal(retained, Math.min(20, (i+1)*6));
        const current = new Set(history.runs.map((row: { runId: string }) => row.runId));
        assert.equal(current.size, retained);
        for (const runId of live) {
          if (current.has(runId)) continue;
          await request('/api/runs/' + runId + '/report', undefined, 404);
          await request('/api/assistant/messages', {runId, message:'主要证据有哪些？'}, 404);
          live.delete(runId);
          benchmark.expiredChecks++;
        }
      } catch (e) { benchmark.failures.push({round: i + 1, id: 'history', message: String(e).slice(0,220)}); }
      benchmark.distinctCases = snapshots.size;
      const memory = process.memoryUsage();
      benchmark.rounds.push({ at, round: i + 1, elapsedMs: round2(performance.now() - begin), retained,
        rssMiB: round2(memory.rss / 1048576), heapMiB: round2(memory.heapUsed / 1048576) });
      if (record) await writeFile(record, JSON.stringify(benchmark, null, 2) + '\n');
    }
    return benchmark;
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

if (import.meta.main) {
  const [count = '5', interval = '0', target] = process.argv.slice(2);
  if (target && !/^[a-z0-9-]+$/.test(target)) throw Error('Use a simple name, e.g. pilot');
  const result = await runEndurance({rounds: Number(count), intervalMs: Number(interval),
    record: target ? 'eval/results/endurance-' + target + '.json' : undefined });
  console.log(JSON.stringify({last: result.rounds.at(-1), successes: result.successes,
    expiredChecks: result.expiredChecks, failures: result.failures.slice(0, 3)}));
  if (result.failures.length) process.exitCode = 1;
}
