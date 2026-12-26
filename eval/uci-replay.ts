/** Public transactions provide item counts, not ground truth for causes. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { createJsonReadOnlyTools, validateBusinessDataset, type BusinessDataset } from '../src/data/json-tools.ts';
import type { DateWindow, Metric } from '../src/domain/contracts.ts';
import { sourceSnapshot } from './source-snapshot.ts';

type Manifest = {
  version: string; aggregatedAt: string; timeMeaning: string; selection: string; derivation: string;
  minDays: number; limit: number; dailySha256: string; scriptSha256: string;
  source: { citation: string; doi: string; license: string; licenseUrl: string; page: string; archiveSha256: string };
  stats: { selectedSkus: string[]; eligibleSkus: number; observedSkuDays: number; workbookSha256: string };
  baselineWindow: DateWindow; anomalyWindow: DateWindow;
};
type Daily = Map<string, number>;
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const root = fileURLToPath(new URL('../', import.meta.url));
const directory = join(root, 'data/uci-replay');
const dates = Array.from({ length: 56 }, (_, i) =>
  new Date(Date.UTC(2011, 8, 5 + i)).toISOString().slice(0, 10));
const baseline = dates.slice(0, 28);
const comparison = dates.slice(28);
const minDays = 14;

function period(rows: Daily, days: string[]) {
  const values = days.flatMap(day => rows.has(day) ? [rows.get(day)!] : []);
  const total = values.reduce((a,b) => a + b, 0);
  return { total, count: values.length, mean: values.length ? total / values.length : null };
}

export async function loadAggregates(dir = directory) {
  const [metadata, csv] = await Promise.all(['manifest.json','daily.csv'].map(name => readFile(join(dir, name))));
  const manifest: Manifest = JSON.parse(metadata.toString());
  if (hash(csv) !== manifest.dailySha256) throw new Error('Daily sales digest mismatch');
  if (manifest.version !== 'uci-online-retail-daily-v1' || manifest.source.doi !== 'https://doi.org/10.24432/C5BW33' ||
      manifest.stats.workbookSha256 !== '43465a06f2ccf7c8b5bd2892bc7defb52f97487934fe93b16ae4c3936424676d' ||
      manifest.minDays !== minDays || manifest.limit !== 60 ||
      manifest.baselineWindow.start !== baseline[0] || manifest.baselineWindow.end !== baseline.at(-1) ||
      manifest.anomalyWindow.start !== comparison[0] || manifest.anomalyWindow.end !== comparison.at(-1) ||
      !Number.isFinite(Date.parse(manifest.aggregatedAt)) || Date.parse(manifest.aggregatedAt) < Date.parse(dates.at(-1)!)) {
    throw new Error('Unrecognized UCI source or replay protocol');
  }
  const selected = manifest.stats.selectedSkus;
  const daily = new Map(selected.map(sku => [sku, new Map<string, number>()]));
  if (!daily.size || daily.size !== selected.length ||
      daily.size !== Math.min(manifest.limit, manifest.stats.eligibleSkus)) throw new Error('Invalid SKU selection');
  const [header, ...lines] = csv.toString('utf8').trimEnd().split(/\r?\n/);
  if (header !== 'skuId,observedDate,units_sold') throw new Error('Unexpected columns in daily aggregate');
  for (const line of lines) {
    const [sku, date, units, extra] = line.split(',');
    const series = daily.get(sku);
    if (extra !== undefined || !series || !/^[0-9]{5}[A-Za-z]{0,2}$/.test(sku) ||
        !dates.includes(date) || !/^[1-9]\d*$/.test(units) || !Number.isSafeInteger(+units)) {
      throw new Error('Invalid daily aggregate row');
    }
    if (series.has(date)) throw new Error('Duplicate SKU and date in daily aggregate');
    series.set(date, +units);
  }
  if (lines.length !== manifest.stats.observedSkuDays) throw new Error('Unexpected observed day count');
  const ranked = selected.map(sku => ({ sku, ...period(daily.get(sku)!, baseline) }))
    .sort((a,b) => b.count - a.count || b.total - a.total || (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0));
  if (ranked.some((r,i) => r.count < minDays || r.sku !== selected[i])) throw new Error('Baseline selection mismatch');
  return { manifest, manifestSha256: hash(metadata), daily };
}

export function dataset(skuId: string, daily: Daily, manifest: Manifest): BusinessDataset {
  const scope = { schemaVersion: 1 as const, caseId: 'uci-201109-' + skuId, storeId: 'uci-online-retail', skuId };
  const { baselineWindow, anomalyWindow, aggregatedAt, source } = manifest;
  return validateBusinessDataset({
    synthetic: false,
    provenance: [source.citation, source.doi, source.license, source.licenseUrl,
      '本地按日汇总的正向交易件数，缺日未知。时间为聚合快照生成及取得时间。'].join(' '),
    diagnosisCase: { ...scope, baselineWindow, anomalyWindow },
    observations: dates.map(day => ({
      ...scope, observationId: scope.caseId + '-' + day, observedDate: day,
      metric: 'units_sold', unit: 'items', source: 'uci-online-retail-daily-extract',
      value: daily.get(day) ?? null, status: daily.has(day) ? 'ok' : 'missing',
      sourceUpdatedAt: daily.has(day) ? aggregatedAt : null, fetchedAt: aggregatedAt,
    })),
  });
}

// Recompute directly from sorted aggregate rows. Do not call the verifier to define expectations.
function expected(daily: Daily) {
  const before = period(daily, baseline);
  const after = period(daily, comparison);
  const comparable = before.count >= minDays && after.count >= minDays;
  const changeRatio = comparable ? after.mean! / before.mean! - 1 : null;
  // Compare rational numbers without rounding at exactly 10% decline.
  const reachesThreshold = 10 * after.total * before.count <= 9 * before.total * after.count;
  const screen = !comparable ? 'insufficient_coverage' : reachesThreshold ? 'threshold_reached' : 'below_threshold';
  return {
    baselineDays: before.count, anomalyDays: after.count,
    baselineDailyAverage: comparable ? before.mean : null, anomalyDailyAverage: comparable ? after.mean : null,
    changeRatio, screen,
  };
}

function close(a: number | null, b: number | null) {
  return a === null || b === null ? a === b : Math.abs(a - b) < 1e-10;
}

async function check(input: BusinessDataset, daily: Daily) {
  const { skuId } = input.diagnosisCase;
  const target = expected(daily);
  const issues: string[] = [];
  try {
    const report = await diagnoseWithTools(input.diagnosisCase, createJsonReadOnlyTools(input), {
      synthetic: false, provenance: input.provenance, minSalesDeclineRatio: 0.1,
      maxFollowUpQueries: 4, maxRepairRounds: 0,
    });
    const summary = report.salesSummary;
    if (summary.baselineDays !== target.baselineDays || summary.anomalyDays !== target.anomalyDays ||
        !close(summary.baselineDailyAverage, target.baselineDailyAverage) ||
        !close(summary.anomalyDailyAverage, target.anomalyDailyAverage) ||
        !close(summary.changeRatio, target.changeRatio)) issues.push('summary_mismatch');
    const { status, reason } = report.verification;
    if (status === 'supported') issues.push('unsupported_assertion');
    if (status !== 'insufficient') issues.push('unexpected_verdict');
    if ((target.screen === 'below_threshold') !== reason.includes('未达到异常判断阈值')) issues.push('screen_mismatch');
    if (report.observations.length !== dates.length || report.observations.some(o =>
      o.metric !== 'units_sold' || o.value !== (daily.get(o.observedDate) ?? null))) issues.push('observation_mismatch');
    if (report.evidence.length) issues.push('unexpected_cause_evidence');
    return { skuId, ...target, status, reason, evidenceCount: report.evidence.length,
      queriedMetrics: report.queriedMetrics, issues };
  } catch {
    return { skuId, ...target, status: 'error' as const, reason: 'Diagnosis failed', evidenceCount: null,
      queriedMetrics: [] as Metric[], issues: ['diagnosis_failed'] };
  }
}

export async function replayUci(dir = directory) {
  const { manifest, manifestSha256, daily } = await loadAggregates(dir);
  const cases = [];
  for (const [skuId, rows] of daily) cases.push(await check(dataset(skuId, rows, manifest), rows));
  const exampleSku = (cases.find(c => c.screen === 'threshold_reached') ?? cases[0]!).skuId;
  const example = dataset(exampleSku, daily.get(exampleSku)!, manifest);
  const count = (predicate: (row: typeof cases[number]) => boolean) => cases.filter(predicate).length;
  const observedSkuDays = manifest.stats.observedSkuDays;
  const result = {
    datasetVersion: manifest.version, synthetic: false, hasCauseLabels: false,
    purpose: 'Historical transactions, observed-day volume checks and abstention only. No causal accuracy estimate.',
    source: manifest.source, aggregatedAt: manifest.aggregatedAt, timeMeaning: manifest.timeMeaning,
    manifestSha256, dailySha256: manifest.dailySha256, environment: { node: process.version, ...await sourceSnapshot() },
    baselineWindow: manifest.baselineWindow, anomalyWindow: manifest.anomalyWindow,
    selection: manifest.selection, derivation: manifest.derivation, minDays, threshold: 0.1,
    caseCount: cases.length, observedSkuDays, missingSkuDays: dates.length * cases.length - observedSkuDays,
    exampleSku, exampleSelection: 'First baseline-ranked SKU reaching the decline threshold, else the first SKU.',
    metrics: {
      comparable: count(c => c.changeRatio !== null),
      thresholdReached: count(c => c.screen === 'threshold_reached'),
      belowThreshold: count(c => c.screen === 'below_threshold'),
      insufficientCoverage: count(c => c.screen === 'insufficient_coverage'),
      withheld: count(c => c.status === 'insufficient'),
      unsupportedAssertions: count(c => c.status === 'supported'),
      mismatches: count(c => c.issues.length > 0),
      queries: cases.reduce((sum,c) => sum + c.queriedMetrics.length, 0),
    },
    cases,
  };
  return { result, example };
}

async function save(path: string, data: unknown) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(data, null, 2) + '\n');
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 2) throw new Error('Usage: node eval/uci-replay.ts');
  const { result, example } = await replayUci();
  await mkdir(join(root, 'eval/results'), { recursive: true });
  await save(join(root, 'eval/results/uci-replay.json'), result);
  await save(join(directory, 'example.json'), example);
  console.log('UCI Online Retail replay, volume and abstention checks only', {
    caseCount: result.caseCount, exampleSku: result.exampleSku, ...result.metrics,
  });
  if (result.metrics.mismatches) process.exitCode = 1;
}
