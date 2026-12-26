import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runEvaluation } from '../eval/run.ts';

test('published experiment digest includes the shared observation rules and scoring code and can be recomputed', async () => {
  const { environment } = await runEvaluation(false);
  const files = environment.sourceFiles;
  assert.ok(Array.isArray(files), 'results must expose the input manifest');
  assert.deepEqual(files, [...new Set(files)].sort());
  for (const critical of ['src/algorithms/daily-observations.ts', 'src/agent/diagnose.ts',
    'src/data/fixtures.ts', 'eval/modules-4-5.ts', 'eval/run.ts']) assert.ok(files.includes(critical), critical);
  assert.ok(files.every(file => file.endsWith('.ts') && !file.includes('results/')));
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file);
    hash.update(await readFile(new URL('../' + file, import.meta.url)));
  }
  assert.equal(hash.digest('hex'), environment.sourceSha256);
});
