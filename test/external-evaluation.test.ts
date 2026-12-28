import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeFixture } from '../src/data/fixtures.ts';

const cli = fileURLToPath(new URL('../eval/external.ts', import.meta.url));
const examples = ['stockout', 'mixed', 'insufficient'].map(scenario => {
  const f = makeFixture(scenario as 'stockout' | 'mixed' | 'insufficient', 0);
  return {
    data: { diagnosisCase: f.diagnosisCase, observations: f.observations, synthetic: true },
    label: { caseId: f.diagnosisCase.caseId, causes: f.goldCauses, decisionSupported: !!f.goldCauses.length },
  };
});
const data = examples.map(e => e.data);
const labels = examples.map(e => e.label);
function localRunner(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'capstone-eval-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return (cases: unknown, consensus: unknown) => {
    const dataPath = join(dir, 'inputs.json');
    const labelPath = join(dir, 'labels.json');
    writeFileSync(dataPath, JSON.stringify(cases));
    writeFileSync(labelPath, JSON.stringify(consensus));
    return spawnSync(process.execPath, [cli, dataPath, labelPath], { encoding: 'utf8' });
  };
}

test('AC8 external CLI pairs by ID, scores both methods and exposes pilot sample counts', t => {
  const run = localRunner(t);
  const result = run(data, [...labels].reverse());
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.caseCount, 3);
  assert.equal(out.independenceVerified, false);
  assert.equal(out.coverage.meetsCaseQuota, false);
  assert.equal(out.module4.singleTop1.denominator, 1);
  assert.equal(out.module4.mixedTop2.denominator, 2);
  assert.equal(out.module4.mixedTop2.full, 2);
  assert.equal(out.module5.correct.denominator, 3);
  assert.equal(out.module5.unsafe.full, 0);
  assert.equal(out.module5.abstained.full, 1);
  assert.equal(out.module5.directAssertionComparison.unsafe.baseline, 1);
  assert.equal(out.module5.directAssertionComparison.queries.baseline, 18);
  assert.equal(out.environment.datasetsSha256, createHash('sha256').update(JSON.stringify(data)).digest('hex'));
  assert.equal(out.environment.consensusSha256, createHash('sha256').update(JSON.stringify([...labels].reverse())).digest('hex'));
  assert.ok(out.environment.sourceFiles.includes('eval/external.ts'));
  assert.equal(out.module5.queries.full, out.cases.reduce((sum: number, row: any) => sum + row.verification.full.queries, 0));
  assert.equal(out.cases[0].caseId, labels[0]!.caseId);
  assert.equal(out.cases[0].verification.full.correct, true);
  assert.equal(out.module5.correct.paired95.length, 2);
  const other = run(data, labels.map(label => ({ ...label, causes: [], decisionSupported: false })));
  assert.equal(other.status, 0, other.stderr);
  const score = JSON.parse(other.stdout);
  assert.deepEqual(score.cases[0].ranking, out.cases[0].ranking);
  assert.equal(score.cases[0].verification.full.status, out.cases[0].verification.full.status);
  assert.equal(score.cases[0].verification.full.correct, false);
  assert.equal(score.module4.singleTop1.paired95, null);
});

test('AC8 CLI rejects missing, extra, duplicate or invalid consensus and labels in Agent inputs', t => {
  const run = localRunner(t);
  const row = data[0]!;
  const cases: [unknown, unknown, RegExp][] = [
    [data, labels.slice(1), /missing|match/i],
    [data, [...labels, { ...labels[0], caseId: 'other' }], /unexpected|match/i],
    [data, [...labels, labels[0]], /duplicate/i],
    [[...data, row], labels, /duplicate/i],
    [[row], [{ ...labels[0], causes: ['invalid'] }], /cause/i],
    [[row], [{ ...labels[0], causes: ['stockout', 'stockout'] }], /cause/i],
    [[row], [{ ...labels[0], decisionSupported: 'false' }], /decisionSupported/i],
    [[row], [{ ...labels[0], decisionSupported: true, causes: [] }], /cause/i],
    [[{ ...row, goldCauses: ['stockout'] }], [labels[0]], /field|key/i],
    [[{ ...row, observations: row.observations.map(obs => ({ ...obs, causes: ['stockout'] })) }], [labels[0]], /field|key/i],
  ];
  for (const [inputs, annotations, expected] of cases) {
    const result = run(inputs, annotations);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, expected);
  }
});
