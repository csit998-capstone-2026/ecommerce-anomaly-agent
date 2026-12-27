import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generate,verify,seal,plan} from '../scripts/retry-study.ts';

test('B14 B26: plan includes the actual policy, HTTP integration, comparators and decision criteria',async()=>{
  const p=await plan();
  assert.deepEqual(p,await plan());
  for(const name of ['scripts/retry-budget/choice.js','scripts/retry-budget/sample.ts','scripts/retry-budget/score.ts',
    'scripts/retry-budget/recommend.ts','scripts/retry-budget/judge.ts','scripts/grouped-routing.ts',
    'scripts/paired-routing-study.ts','specs/006-retry-budget/experiment.md','e2e/retry-budget.test.ts','test/retry-judge.test.ts'])
    assert.match(p.files[name],/^[a-f0-9]{64}$/);
  assert.match(p.source,/^[a-f0-9]{64}$/);
  assert.equal(p.slots,64);
});
test('B26: each profile is reproducible and a malformed, partial, reordered or extra result cannot pass',async t=>{
  const root=await mkdtemp(join(tmpdir(),'quote-lock-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'try');
  const s=generate('development',2);
  await seal(path,s);
  await assert.rejects(seal(path,'updated'));
  const read=await readFile(path,'utf8');assert.equal(read,s);
  const rows=verify(read,'development',2);
  assert.equal(rows.length,20);assert.equal(rows[0]!.n,64);
  assert.equal(read,generate('development',2));
  const lines=read.trimEnd().split('\n'),bad=JSON.parse(lines[0]!);
  bad.methods.reference.good++;
  for(const changed of [s.slice(0,-4),s+'\n',lines.slice().reverse().join('\n')+'\n',s.replace(lines[0]!,JSON.stringify(bad))])
    assert.throws(()=>verify(changed,'development',2));
  assert.throws(()=>verify(read,'confirmation',2));
});
