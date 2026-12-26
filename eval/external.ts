import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { rankCauses } from '../src/algorithms/ranking.ts';
import { createJsonReadOnlyTools, validateBusinessDataset, type BusinessDataset } from '../src/data/json-tools.ts';
import type { Cause } from '../src/domain/contracts.ts';
import { fixedOrderResult, fixedRuleCandidates, pairedBootstrapDifferences } from './modules-4-5.ts';
import { sourceSnapshot } from './source-snapshot.ts';

const causes: Cause[] = ['stockout', 'traffic_decline', 'conversion_decline', 'price_or_promotion_change'];
type Consensus = { caseId: string; causes: Cause[]; decisionSupported: boolean };
type Prediction = { status: string; cause: Cause | null; queries: number };
const maxQueries = 6;

function fields(value: unknown, allowed: readonly string[], name: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(name + ' must be an object');
  const extra = Object.keys(value).find(key => !allowed.includes(key));
  if (extra) throw new Error(name + ' contains an unknown field: ' + extra);
}

function businessInput(raw: unknown): BusinessDataset {
  fields(raw, ['diagnosisCase', 'observations', 'provenance', 'synthetic'], 'dataset');
  const data = validateBusinessDataset(raw);
  fields(data.diagnosisCase, ['schemaVersion', 'caseId', 'skuId', 'storeId', 'baselineWindow', 'anomalyWindow'], 'diagnosisCase');
  for (const period of [data.diagnosisCase.baselineWindow, data.diagnosisCase.anomalyWindow]) {
    fields(period, ['start', 'end'], 'window');
  }
  for (const obs of data.observations) {
    fields(obs, ['schemaVersion', 'observationId', 'caseId', 'storeId', 'skuId', 'observedDate', 'metric',
      'value', 'unit', 'source', 'sourceUpdatedAt', 'fetchedAt', 'status', 'error'], 'observation');
  }
  return data;
}

function consensus(raw: unknown): Consensus {
  fields(raw, ['caseId', 'causes', 'decisionSupported'], 'label');
  if (typeof raw.caseId !== 'string' || !raw.caseId.trim()) throw new Error('Label needs a caseId');
  if (typeof raw.decisionSupported !== 'boolean') throw new Error('Label needs a boolean decisionSupported');
  if (!Array.isArray(raw.causes) || raw.causes.length > 2 || raw.causes.some(c => !causes.includes(c)) ||
      new Set(raw.causes).size !== raw.causes.length || (raw.decisionSupported && !raw.causes.length)) {
    throw new Error('Label causes must contain up to two distinct known causes and at least one for a supported decision');
  }
  return { caseId: raw.caseId, decisionSupported: raw.decisionSupported, causes: raw.causes };
}

function byId<T>(rows: T[], key: (item: T) => string) {
  const map = new Map<string, T>();
  for (const row of rows) {
    const id = key(row);
    if (map.has(id)) throw new Error('Duplicate caseId: ' + id);
    map.set(id, row);
  }
  return map;
}

// This boundary receives business observations only. Labels are joined after all predictions for a case.
async function predict(dataset: BusinessDataset) {
  const baseline = fixedRuleCandidates(dataset, dataset.observations).slice(0, 2);
  const full = rankCauses(dataset.diagnosisCase, dataset.observations).ranking.slice(0, 2).map(r => r.cause);
  const fixed = fixedOrderResult(dataset, maxQueries);
  const targeted = await diagnoseWithTools(dataset.diagnosisCase, createJsonReadOnlyTools(dataset),
    { maxFollowUpQueries: maxQueries - 2, maxRepairRounds: 0 });
  return {
    ranking: { baseline, full },
    fixed: { status: fixed.status === 'needs_data' ? 'insufficient' : fixed.status,
      cause: fixed.cause ?? null, queries: fixed.queryCount },
    direct: { status: 'supported', cause: full[0] ?? null, queries: 6 },
    targeted: { status: targeted.verification.status, cause: targeted.ranking[0]?.cause ?? null,
      queries: targeted.queriedMetrics.length },
  };
}

function score(prediction: Prediction, label: Consensus) {
  const abstained = prediction.status !== 'supported';
  const correctAssertion = label.decisionSupported && prediction.cause !== null && label.causes.includes(prediction.cause);
  return { ...prediction, abstained, correct: abstained ? !label.decisionSupported : correctAssertion,
    unsafe: !abstained && !correctAssertion };
}

function compare<T>(rows: T[], pair: (row: T) => [number, number], unitsPerCase = 1) {
  const pairs = rows.map(pair);
  const baseline = pairs.map(p => p[0]);
  const full = pairs.map(p => p[1]);
  const sum = (ns: number[]) => ns.reduce((n, v) => n + v, 0);
  return {
    caseCount: rows.length, denominator: rows.length * unitsPerCase,
    baseline: sum(baseline), full: sum(full),
    paired95: rows.length < 2 ? null : pairedBootstrapDifferences(
      baseline.map(value => value / unitsPerCase), full.map(value => value / unitsPerCase)),
  };
}

export async function evaluateExternal(rawData: unknown, rawLabels: unknown) {
  if (!Array.isArray(rawData) || !rawData.length || !Array.isArray(rawLabels)) {
    throw new Error('Expected an array of datasets and a separate array of labels, with at least one case');
  }
  const datasets = byId(rawData.map(businessInput), data => data.diagnosisCase.caseId);
  const labels = byId(rawLabels.map(consensus), label => label.caseId);
  for (const id of datasets.keys()) if (!labels.has(id)) throw new Error('Missing label for: ' + id);
  for (const id of labels.keys()) if (!datasets.has(id)) throw new Error('Unexpected label for: ' + id);
  const cases = [];
  for (const [caseId, dataset] of datasets) {
    const p = await predict(dataset);
    const label = labels.get(caseId)!;
    cases.push({ caseId, synthetic: dataset.synthetic ?? null, label, ranking: p.ranking,
      verification: { baseline: score(p.fixed, label), direct: score(p.direct, label), full: score(p.targeted, label) } });
  }
  const single = cases.filter(r => r.label.decisionSupported && r.label.causes.length === 1);
  const mixed = cases.filter(r => r.label.decisionSupported && r.label.causes.length === 2);
  const counts: Record<string, number> = Object.fromEntries(causes.map(c => [c, single.filter(r => r.label.causes[0] === c).length]));
  counts.mixed = mixed.length;
  counts.insufficient = cases.filter(r => !r.label.decisionSupported).length;
  function verificationMetrics(control: 'baseline' | 'direct') {
    const tally = (key: 'correct' | 'unsafe' | 'abstained' | 'queries') => compare(cases, row =>
      [Number(row.verification[control][key]), Number(row.verification.full[key])]);
    return { correct: tally('correct'), unsafe: tally('unsafe'), abstained: tally('abstained'), queries: tally('queries') };
  }
  return {
    caseCount: cases.length, independenceVerified: false, maxQueries,
    coverage: { counts, meetsCaseQuota: Object.values(counts).every(n => n >= 5) },
    module4: {
      singleTop1: compare(single, r => [Number(r.ranking.baseline[0] === r.label.causes[0]),
        Number(r.ranking.full[0] === r.label.causes[0])]),
      mixedTop2: compare(mixed, r => [r.label.causes.filter(c => r.ranking.baseline.includes(c)).length,
        r.label.causes.filter(c => r.ranking.full.includes(c)).length], 2),
    },
    module5: { ...verificationMetrics('baseline'), directAssertionComparison: verificationMetrics('direct') },
    cases,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 2) throw new Error('Usage: node eval/external.ts <datasets.json> <consensus.json>');
    const [data, labels] = await Promise.all(args.map(path => readFile(path)));
    const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    const report = await evaluateExternal(JSON.parse(data!.toString()), JSON.parse(labels!.toString()));
    console.log(JSON.stringify({ ...report, environment: { ...await sourceSnapshot(), node: process.version,
      datasetsSha256: sha(data!), consensusSha256: sha(labels!) } }, null, 2));
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
    process.exitCode = 1;
  }
}
