import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/generate-mock-bundle.ts', import.meta.url));
test('a frozen mock bundle has reproducible bytes, separate inputs, importable examples and guarded regeneration', async t => {
  const tmp = await mkdtemp(join(tmpdir(), '998-mock-pack-'));
  t.after(() => rm(tmp, {recursive:true, force:true}));
  const dir = join(tmp, 'pack');
  const generate = () => execFileSync(process.execPath, [script, dir], {stdio:'pipe'});
  generate();
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.seed, 20261202);
  assert.deepEqual(manifest.counts.evaluation, {scheduler:72, budget:72, policy:108, commerce:72});
  for (const [file, hash] of Object.entries(manifest.sha256)) {
    const bytes = await readFile(join(dir, file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash);
  }
  const ids = new Set();
  for (const split of ['development','evaluation']) {
    for (const stream of ['scheduler','budget','policy','commerce']) {
      const parse = async (suffix:string) => JSON.parse(await readFile(join(dir, split,stream+'.'+suffix+'.json'),'utf8'));
      const inputs = await parse('inputs'), labels = await parse('labels');
      assert.deepEqual(inputs.map((r:any) => r.caseId ?? r.diagnosisCase.caseId).sort(),
        labels.map((r:any) => r.caseId).sort());
      for (const row of inputs) {
        assert.equal(row.expected, undefined);
        assert.equal(row.family, undefined);
        assert.equal(row.causes, undefined);
        const id = row.caseId ?? row.diagnosisCase.caseId;
        assert.ok(!ids.has(id)); ids.add(id);
      }
    }
  }
  for (const file of Object.keys(manifest.sha256).filter(f => f.startsWith('examples/'))) {
    const example = JSON.parse(await readFile(join(dir, file), 'utf8'));
    assert.ok(example.synthetic && example.diagnosisCase.skuId && example.observations.length);
  }
  const scoresPath = join(tmp, 'scores.json');
  const scorer = fileURLToPath(new URL('../scripts/score-mock-bundle.ts', import.meta.url));
  const score = () => execFileSync(process.execPath, [scorer, dir, scoresPath], {stdio:'pipe'});
  score();
  const scores = JSON.parse(await readFile(scoresPath, 'utf8'));
  assert.equal(scores.commerce.caseCount, 72);
  assert.equal(scores.commerce.module4.singleTop1.denominator, 48);
  assert.equal(scores.commerce.module4.mixedTop2.denominator, 24);
  for (const name of ['withoutTemporal','withoutQuality','withoutCounterEvidence']) {
    assert.equal(scores.rankingAblations[name].cases.length, 60);
    assert.equal(scores.rankingAblations[name].mixedTrueLabels, 24);
    assert.equal(scores.rankingAblations[name].singleCases, 48);
  }
  generate();
  const firstInput = join(dir, 'evaluation/commerce.inputs.json');
  await writeFile(firstInput, '[]');
  assert.throws(generate, /differ|modified|changed/i);
  assert.throws(score, /Changed evaluation file/);
  assert.equal(await readFile(firstInput, 'utf8'), '[]');
});
