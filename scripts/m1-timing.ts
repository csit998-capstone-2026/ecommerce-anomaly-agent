/** Controlled local timer experiment. No network calls or production timings. */
import { hash, randomUUID } from 'node:crypto';
import { open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { executeTaskGraph, type TaskExecutionEvent } from '../src/agent/task-executor.ts';

const seed = 48571;
const durations = [19, 22, 17, 24, 20, 18, 21, 23, 16];
const graphs = {
  chain: [[], [0], [1], [2], [3], [4]],
  fan: [[], [0], [0], [0], [0], [1, 2, 3, 4], [5]],
  reads: [[], [], [], [0, 1], [2], [3, 4], [5]],
  branches: [[], [], [0], [1], [2], [3], [4], [5], [6, 7]],
};
const faults = ['none', 'root', 'middle', 'leaf', 'stale', 'twice', 'separate', 'permanent', 'forbidden'] as const;
const retries = new Set(['twice', 'separate']);
const controls = new Set(['none', 'permanent', 'forbidden']);
const rounds = 12;
const limitMs = 29 * 60 * 1000;
type Method = 'local' | 'restart';
type Shape = keyof typeof graphs;

export function cells() {
  const values = [];
  for (const shape of Object.keys(graphs) as Shape[]) for (const parallel of [1, 3])
    for (const scale of [1, 3]) for (const fault of faults) {
      values.push({ id: [shape, parallel, scale, fault].join('-'), shape, parallel, scale, fault });
    }
  return values;
}
type Cell = ReturnType<typeof cells>[number];
type Planned = { cell: Cell; round: number; first: Method };

export function plan(): Planned[] {
  let state = seed;
  function shuffle<T>(items: T[]) {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const j = Math.floor((state / 2 ** 32) * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  }
  const assigned = shuffle(cells()).map((cell, i) => ({ cell, parity: i % 2 }));
  const pairs: Planned[] = [];
  for (let round = 0; round < rounds; round++) {
    for (const { cell, parity } of shuffle(assigned)) {
      pairs.push({ cell, round, first: round % 2 === parity ? 'local' : 'restart' });
    }
  }
  return pairs;
}

type Wait = (ms: number) => Promise<void>;
const timer: Wait = ms => delay(ms);
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const noTimer: Wait = async () => {};
const matches = (a: string[], b: Set<string>) => a.length === b.size && new Set(a).size === a.length &&
  a.every(id => b.has(id));

export async function execute(cell: Cell, method: Method, wait: Wait = timer) {
  const { shape, fault, parallel, scale } = cell;
  const dependencies: number[][] = graphs[shape];
  const leaf = dependencies.length - 1, middle = Math.floor(leaf / 2);
  const maxRepairs = retries.has(fault) ? 2 : 1;
  const desiredRounds = ['none', 'forbidden'].includes(fault) ? 0 : maxRepairs;
  const desiredStatus = fault === 'permanent' ? 'exhausted' : fault === 'forbidden' ? 'forbidden' : 'completed';
  const clean: string[] = [];
  for (const [i, parents] of dependencies.entries()) clean.push(i + '(' + parents.map(p => clean[p]).join(',') + ')');
  const completed = new Set<string>();
  const waves: string[] = [];
  const errors: string[] = [];
  let bad = -1, poison = fault === 'stale';
  let calls = 0, virtualMs = 0, failures = 0, roundsUsed = 0, active = 0, peak = 0;
  let status = 'completed';
  const attempts = dependencies.map(() => 0);
  const tasks = dependencies.map((parents, i) => ({
    id: String(i), dependsOn: parents.map(String),
    anomalySeverity: 1 - i / dependencies.length, estimatedCost: durations[i]!,
    async run(values: ReadonlyMap<string, unknown>) {
      calls++;
      attempts[i]++;
      active++;
      peak = Math.max(peak, active);
      try {
        await wait(durations[i]! * scale);
      } finally {
        active--;
      }
      const firstAttempt = attempts[i] === 1;
      const shouldFail = (fault === 'root' && i === 0 && firstAttempt) ||
        ((fault === 'leaf' || fault === 'separate') && i === leaf && firstAttempt) ||
        (i === middle && (fault === 'permanent' || (fault === 'twice' && attempts[i]! <= 2) ||
          (['middle', 'separate', 'forbidden'].includes(fault) && firstAttempt)));
      if (shouldFail) {
        failures++;
        bad = i;
        throw new Error('injected rejection');
      }
      return (poison && i === 0 ? '#' : '') + i + '(' + parents.map(p => values.get(String(p))).join(',') + ')';
    },
  }));

  const observe = (event: TaskExecutionEvent) => {
    const ids = event.taskIds;
    if (event.kind === 'dispatch') {
      if (ids.length > parallel || !ids.length || new Set(ids).size !== ids.length ||
          ids.some(id => completed.has(id) || !dependencies[+id]?.every(p => completed.has(String(p))))) {
        errors.push('dependency or concurrency violation');
      }
      waves.push(ids.join(''));
      virtualMs += Math.max(...ids.map(id => durations[+id]! * scale));
    } else if (event.kind === 'completed') {
      for (const id of ids) completed.add(id);
    } else {
      const invalid = new Set([String(bad)]);
      for (const [i, parents] of dependencies.entries()) {
        if (parents.some(p => invalid.has(String(p)))) invalid.add(String(i));
      }
      for (const key of invalid) completed.delete(key);
      if (!matches(ids, invalid) || !matches(event.preservedTaskIds ?? [], completed)) errors.push('repair scope');
      roundsUsed++;
      bad = -1;
    }
  };

  // Timed region includes dispatch, waiting for the entire wave, failure, and repair.
  const start = performance.now();
  while (true) {
    try {
      const result = await executeTaskGraph(tasks, {
        dispatch: 'batch', maxParallel: parallel, maxRepairRounds: method === 'restart' ? 0 : maxRepairs,
        shouldRetryFailure: () => fault !== 'forbidden', onEvent: observe,
        verdict(values) {
          if (!poison) return [];
          if (!String(values.get(String(leaf))).includes('#')) errors.push('contamination not exercised');
          poison = false;
          bad = 0;
          return ['0'];
        },
      });
      if (result.results.size !== clean.length || clean.some((v, i) => result.results.get(String(i)) !== v)) {
        errors.push('dirty final output');
      }
      break;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (bad >= 0 && message.startsWith('Non-retryable task failure')) {
        status = 'forbidden';
        break;
      }
      if (bad < 0 || !message.startsWith('Repair budget exhausted')) {
        errors.push('unexpected exception: ' + message);
        status = 'unexpected';
        break;
      }
      if (method !== 'restart' || roundsUsed >= maxRepairs) {
        status = 'exhausted';
        break;
      }
      // Same retry budget, but lose every intermediate result and restart.
      completed.clear();
      roundsUsed++;
      bad = -1;
    }
  }
  const wallMs = round3(performance.now() - start);
  const expectedFailures = ['none', 'stale'].includes(fault) ? 0 : fault === 'permanent' ? 2 : maxRepairs;
  if (failures !== expectedFailures || active || peak > parallel || poison || roundsUsed !== desiredRounds ||
      status !== desiredStatus || waves.join('').length !== calls) errors.push('fault handling or accounting');
  return { wallMs, virtualMs, calls, peak, rounds: roundsUsed, failures, status, waves, errors };
}

export async function measurePair(item: Planned, wait: Wait = timer) {
  const { cell, round, first } = item;
  const a = await execute(cell, first, wait);
  const b = await execute(cell, first === 'local' ? 'restart' : 'local', wait);
  return {
    ...cell, round, first, local: first === 'local' ? a : b, restart: first === 'local' ? b : a,
  };
}
export type Pair = Awaited<ReturnType<typeof measurePair>>;

export function quantile(values: number[], p: number) {
  if (!values.length || p <= 0 || p > 1) throw new Error('Expected values and p in (0, 1]');
  return values.toSorted((a, b) => a - b)[Math.ceil(p * values.length) - 1]!;
}
const pct = (restart: number, local: number) => round3(100 * (restart - local) / restart);

// Pair adjacent rounds into six balanced blocks. Enumerate every ordered bootstrap
// resample of the six whole blocks. No individual node, call, or case is resampled alone.
export function interval(rows: Pair[]) {
  const blocks = Array.from({ length: rounds / 2 }, () => ({ n: 0, full: 0, local: 0 }));
  for (const row of rows) {
    const block = blocks[Math.floor(row.round / 2)]!;
    block.n++;
    block.full += row.restart.wallMs;
    block.local += row.local.wallMs;
  }
  if (!blocks.every(b => b.n && b.n === blocks[0]!.n && b.full > 0)) return null;
  const gains: number[] = [];
  function enumerate(i: number, full: number, local: number) {
    if (i === blocks.length) { gains.push(pct(full, local)); return; }
    for (const b of blocks) enumerate(i + 1, full + b.full, local + b.local);
  }
  enumerate(0, 0, 0);
  return [quantile(gains, 0.025), quantile(gains, 0.975)];
}

export function summarize(rows: Pair[]) {
  function stats(method: Method) {
    const times = rows.map(row => row[method].wallMs);
    return {
      wallMs: round3(times.reduce((n, t) => n + t, 0)), p50: quantile(times, 0.5), p95: quantile(times, 0.95),
      virtualMs: rows.reduce((n, r) => n + r[method].virtualMs, 0),
      calls: rows.reduce((n, r) => n + r[method].calls, 0),
      stopped: rows.filter(r => r[method].status !== 'completed').length,
    };
  }
  const local = stats('local'), restart = stats('restart');
  const delta = rows.map(r => round3(r.restart.wallMs - r.local.wallMs));
  const relativeErrors = rows.flatMap(r => [r.local, r.restart].map(t =>
    round3(100 * Math.abs(t.wallMs - t.virtualMs) / t.virtualMs)));
  return {
    pairs: rows.length, invalidPairs: rows.filter(r => r.local.errors.length || r.restart.errors.length).length,
    local, restart, savingsPct: pct(restart.wallMs, local.wallMs), pairedBlock95Pct: interval(rows),
    deltaMs: { p50: quantile(delta, .5), p95: quantile(delta, .95) },
    absoluteClockErrorPct: { p50: quantile(relativeErrors, .5), p95: quantile(relativeErrors, .95) },
    moreCalls: rows.filter(r => r.local.calls > r.restart.calls).length,
    fewerCalls: rows.filter(r => r.local.calls < r.restart.calls).length,
    fasterWall: rows.filter(r => r.local.wallMs < r.restart.wallMs).length,
  };
}

function grouped(rows: Pair[], key: keyof Pair) {
  return Object.fromEntries(Array.from(Map.groupBy(rows, r => String(r[key])),
    ([name, group]) => [name, summarize(group)] as const));
}

function evaluate(rows: Pair[]) {
  const cases = rows.filter(p => !controls.has(p.fault));
  const primary = summarize(cases);
  const byFault = grouped(rows, 'fault');
  const criteria = {
    allPairsComplete: rows.length === plan().length,
    noViolations: rows.every(p => !p.local.errors.length && !p.restart.errors.length),
    noExtraPrimaryCalls: primary.moreCalls === 0,
    atLeastFivePctSaved: primary.savingsPct >= 5,
    lowerBoundPositive: (primary.pairedBlock95Pct?.[0] ?? 0) > 0,
    noFaultControlWithinFivePct: Math.abs(byFault.none!.savingsPct) <= 5,
    clockMedianWithinTenPct: primary.absoluteClockErrorPct.p50 <= 10,
    clockP95WithinTwentyPct: primary.absoluteClockErrorPct.p95 <= 20,
  };
  return {
    primary, byFault, all: summarize(rows),
    primaryBy: { shape: grouped(cases, 'shape'), parallel: grouped(cases, 'parallel'),
      scale: grouped(cases, 'scale'), first: grouped(cases, 'first') },
    gate: { ...criteria, passed: Object.values(criteria).every(Boolean) },
  };
}

const progress = new URL('../eval/results/m1-timing.progress.jsonl', import.meta.url);
const target = new URL('../eval/results/m1-timing.json', import.meta.url);

async function run() {
  const list = plan();
  const start = performance.now(), cpu = process.cpuUsage(), startedAt = new Date().toISOString();
  const sourceHashes: Record<string, string> = {};
  for (const path of ['scripts/m1-timing.ts', 'src/agent/task-executor.ts', 'src/algorithms/scheduler.ts',
    'specs/001-single-sku-sales-diagnosis/m1-timing.md']) {
    sourceHashes[path] = hash('sha256', await readFile(new URL('../' + path, import.meta.url)));
  }
  const header = { version: 'm1-timing-v1', synthetic: true, sourceHashes, node: process.version, platform: process.platform,
    arch: process.arch, startedAt, planned: list.length, pid: process.pid,
    factors: { graphs, durations, parallel: [1, 3], scale: [1, 3], faults, seed, rounds, limitMs } };
  const output = await open(progress, 'wx');
  const rows: Pair[] = [];
  let interruption: string | null = null;
  const stop = () => { interruption = 'Received stop signal'; };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await output.writeFile(JSON.stringify(header) + '\n');
    console.log('Started', startedAt, 'pid', process.pid, 'planned pairs', list.length,
      'progress eval/results/m1-timing.progress.jsonl');
    await measurePair({ cell: cells()[0]!, round: -1, first: 'local' });
    for (const item of list) {
      if (performance.now() - start >= limitMs) interruption = 'Time limit';
      if (interruption) break;
      const pair = await measurePair(item);
      rows.push(pair);
      const elapsedMs = Math.round(performance.now() - start);
      await output.writeFile(JSON.stringify({ completed: rows.length, elapsedMs, pair }) + '\n');
      if (rows.length % 72 === 0) {
        await output.sync();
        console.log('Completed', rows.length, '/', list.length, 'elapsed s', Math.round(elapsedMs / 1000),
          'estimated remaining s', Math.round(elapsedMs / rows.length * (list.length - rows.length) / 1000));
      }
    }
  } catch (error) {
    interruption = error instanceof Error ? error.message : String(error);
  } finally {
    await output.close();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
  const wallMs = round3(performance.now() - start);
  const usage = process.cpuUsage(cpu);
  const completed = !interruption && rows.length === list.length;
  const analysis = completed ? evaluate(rows) : null;
  const result = {
    ...header, completed, interruption, endedAt: new Date().toISOString(), runWallMs: wallMs,
    measurementCpuMs: (usage.user + usage.system) / 1000, measuredPairs: rows.length, analysis, rows,
  };
  const temporary = new URL(target.href + '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, JSON.stringify(result) + '\n');
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
  await rm(progress, { force: true });
  console.log(JSON.stringify({ completed, interruption, wallMs, gate: analysis?.gate,
    output: 'eval/results/m1-timing.json' }, null, 2));
  if (!completed || !analysis?.gate.noViolations) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length > 2) throw new Error('Usage: node scripts/m1-timing.ts');
  run().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
