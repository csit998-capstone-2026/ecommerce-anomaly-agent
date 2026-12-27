import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {verifiedResults,preview,formatPreview,sample,fromFile} from '../scripts/fixed-demo.ts';

test('R495,R502: verify bytes before interpreting fixed replay summaries or enabling comparisons',async()=>{
  const bytes=await readFile(new URL('../eval/results/fixed-recheck.json',import.meta.url));
  const stored=verifiedResults(bytes);
  assert.equal(stored.overall[0].inputs,2556);
  const result=JSON.parse(bytes.toString());
  result.decision.pass=!result.decision.pass;
  assert.throws(()=>verifiedResults(Buffer.from(JSON.stringify(result)+'\n')));
  result.decision.pass=!result.decision.pass;result.groups.reverse();
  assert.throws(()=>verifiedResults(Buffer.from(JSON.stringify(result)+'\n')));
});

test('R496–497: show both budgets and the missed promotion even when both answers defer',async()=>{
  const x=await preview();
  assert.deepEqual(x.map(z=>z.limit),[4,5]);
  const [four,five]=x;
  assert.deepEqual([four.pair.existing.sequence,four.pair.project.sequence],['uvsovo','uvso']);
  assert.deepEqual([five.pair.existing.sequence,five.pair.first.sequence,five.pair.project.sequence],['uvsovom','uvso','uvsovom']);
  assert.notEqual(five.pair.existing.view,five.pair.first.view);
  assert.equal(five.pair.first.decision,five.pair.existing.decision);
  assert.equal(five.pair.project.view,five.pair.existing.view);
  const text=formatPreview(x);
  for(const term of ['补查上限 4','补查上限 5','促销','访客','未读','推演','暂缓','行','固定','补交','原方案','末次','额外'])assert.ok(text.includes(term),term);
  assert.ok(!text.includes(sample().diagnosisCase.caseId));
});

test('R500–501: reject ambiguous or excessive local data without disclosing file names or contents',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'private-fixture-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'private-customer.json'),link=join(dir,'masked.json');
  const data=sample(),before=JSON.stringify(data);
  await writeFile(file,before);await symlink(file,link);
  assert.deepEqual(await fromFile(file),JSON.parse(before));
  await assert.rejects(fromFile(link));await assert.rejects(fromFile(dir));
  for(const raw of [' '.repeat(1048576)+before,'{"token":1,"token":2}',before.replace('caseId','forbidden'),
    Buffer.from([0xff,0x01]),'SHOULD-NOT-LEAK']){
    await writeFile(file,raw);await assert.rejects(fromFile(file));
  }
  for(const args of [['--input',file],['--input'],['--serve'],['--input',file,file],['--input','https://example.invalid/x']]){
    const r=spawnSync(process.execPath,['scripts/fixed-demo.ts',...args],{encoding:'utf8',timeout:8000});
    assert.equal(r.status,1);assert.equal(r.stdout,'');
    assert.doesNotMatch(r.stderr,/SHOULD-NOT-LEAK|private-customer|private-fixture|\bstack\b|\.ts:\d|example\.invalid|\/Users/);
    assert.match(r.stderr,/报表|用法/);
  }
});
