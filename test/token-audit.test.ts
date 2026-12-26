import assert from 'node:assert/strict';
import test from 'node:test';
import { getEncoding } from 'js-tiktoken';
import { selectContext, type ContextChunk } from '../src/algorithms/context-budget.ts';
import { diagnoseFixture } from '../src/agent/diagnose.ts';
import { makeFixture } from '../src/data/fixtures.ts';

const chunks: ContextChunk[] = [
  { id: 'one', fullText:'A longer original text', summaryText:'abc', category:'stockout' },
  { id: 'two', fullText:'A longer original text', summaryText:'abc', category:'counter_evidence' },
];

test('an injected counter changes feasibility and is called once per distinct text', () => {
  const calls: string[] = [];
  const result = selectContext(chunks, 4, text => {calls.push(text);return text.length;});
  assert.equal(result.items.length,1);
  assert.equal(result.estimatedTokens,3);
  assert.deepEqual(calls.sort(),['A longer original text','abc']);
});
test('reject zero, unsafe or fractional supplied token counts for nonempty content', () => {
  for (const count of [0,-1,0.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(() => selectContext(chunks,1,() => count),/token count/i);
  }
});
test('an Agent can apply an offline tokenizer while preserving raw observations and eligibility',async () => {
  const fixture = makeFixture('mixed',0);
  const encoding = getEncoding('cl100k_base');
  const count = (s:string) => encoding.encode(s, [], []).length;
  const baseline = await diagnoseFixture(fixture);
  const checked = await diagnoseFixture(fixture, {
    contextWindowTokens:100, reservedContextTokens:50, contextTokenCounter:count,
  });
  assert.deepEqual(checked.verification,baseline.verification);
  assert.deepEqual(checked.observations,baseline.observations);
  assert.equal(checked.context.estimatedTokens,checked.context.items.reduce((n,q)=>n+count(q.text),0));
  assert.ok(checked.context.estimatedTokens<=50);
  assert.equal(checked.tokenAccounting,'provided-counter');
  assert.equal(baseline.tokenAccounting,'heuristic');
});
