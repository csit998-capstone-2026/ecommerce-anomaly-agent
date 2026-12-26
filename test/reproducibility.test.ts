import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {checkArchives, extendedScripts} from '../scripts/reproduce.ts';
import {buildLedgers} from '../eval/independent-review.ts';

test('research archives are immutable and excluded from the runnable defaults',async()=>{
  await checkArchives();
  await assert.rejects(checkArchives(async()=>Buffer.from('{}')),/archive/i);
  assert.ok(extendedScripts.includes('order-check'));
  assert.ok(!extendedScripts.some(k=>k.includes('first')));
  assert.equal(new Set(extendedScripts).size,extendedScripts.length);
});
test('the live basket example is an unlabelled extract of a reproducible ledger',async()=>{
  const sample=JSON.parse(await readFile(new URL('../data/rehearsal/basket.json',import.meta.url),'utf8'));
  const expected=buildLedgers().find(l=>l.template===0&&l.family==='I')!;
  assert.deepEqual(Object.keys(sample).sort(),['diagnosisCase','observations','provenance','synthetic']);
  assert.equal(sample.synthetic,true);
  assert.deepEqual(sample.diagnosisCase,expected.scope);
  assert.deepEqual(sample.observations,expected.rows);
});
