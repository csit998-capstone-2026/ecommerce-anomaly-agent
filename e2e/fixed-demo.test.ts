import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compareFile,formatComparison} from '../scripts/immutable/compare-file.ts';
import {sample} from '../scripts/fixed-demo.ts';
import {start} from './operator-service.ts';

test('R498–499: the fixed-file client submits once per method, checks replies, then discards both isolated sessions',async t=>{
  const example=sample();
  const normal=await start(t);
  const other=await compareFile(example);
  assert.deepEqual([other.existing.sequence,other.project.sequence,other.saved,other.removed],['uvsovo','uvso',2,56]);
  assert.equal(other.project.steps,2);assert.equal(other.project.checks,1);
  assert.deepEqual(other.project.receipt,{completed:1,accepted:1,replayed:1,calls:4,checked:4,blocked:1});
  assert.deepEqual(other.existing.receipt,{completed:1,accepted:1,replayed:1,calls:6,checked:6,blocked:0});
  assert.equal(other.decision,'uncertain');
  assert.doesNotMatch(JSON.stringify(other),/caseId|runId|skuId|storeId|observationId|sourceUpdatedAt|inputVersion/);
  const text=formatComparison(other);
  for(const word of ['补交','2 次','推演','回执','未执行','复用','固定'])assert.ok(text.includes(word),word);
  const same=await compareFile(normal.example);
  assert.equal(same.saved,0);assert.equal(same.project.checks,0);
  assert.match(formatComparison(same),/没有|无需/);
  assert.equal((await normal.call('/api/operations')).data.counts.accepted,0);
  const ticket=await normal.submit('original-did-not-change',example);
  const result=await normal.finished(ticket.data.statusUrl);
  assert.deepEqual([result.progress.blocked,result.progress.reads],[0,6]);
});

test('R499–500: a mismatched receipt, altered report, incomplete answer, or false adapter count prevents comparative claims',async()=>{
  for(const part of ['/receipt','/report','/messages','/operations']){
    let hit=false;
    const fault:typeof fetch=async(url,init)=>{
      const res=await fetch(url,init);
      if(!String(url).endsWith(part))return res;
      hit=true;const data=await res.json();
      if(part==='/receipt')data.runId='wrong';
      if(part==='/report')data.recommendation='wrong';
      if(part==='/messages')data.referenceIds=['bad-id'];
      if(part==='/operations')data.adapters.calls++;
      return Response.json(data);
    };
    await assert.rejects(compareFile(sample(),fault));assert.ok(hit);
  }
});

test('R501–503: a local command accepts the nominated file, emits no raw rows and leaves its bytes untouched',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'bounded-input-'));t.after(()=>rm(folder,{recursive:true,force:true}));
  const file=join(folder,'private-data.json');
  const data=sample(),raw=JSON.stringify(data);await writeFile(file,raw);
  const child=spawn(process.execPath,['scripts/fixed-demo.ts','--input',file],{timeout:15000});
  let stdout='',stderr='';
  child.stdout.on('data',v=>stdout+=v);child.stderr.on('data',v=>stderr+=v);
  const [code]=await once(child,'close');assert.equal(code,0,stderr);
  assert.equal(stderr,'');assert.match(stdout,/2 次/);assert.match(stdout,/一致/);
  for(const value of [file,folder,...Object.values(data.diagnosisCase).filter(x=>typeof x==='string')])assert.ok(!stdout.includes(value));
  assert.equal(await readFile(file,'utf8'),raw);
});
