import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fromLedger} from '../scripts/service-replay.ts';
import {buildPublication,stage,verifyOutputs} from '../scripts/service-publication.ts';

const bytes=await readFile('eval/archive/operator-interrupted.ndjson');
const ref=fromLedger(bytes);

test('R411: independently reconstructed results appear only as counts, never promote a partial preview',async()=>{
  const initial=await buildPublication({interrupted:bytes},ref);
  const obj=JSON.parse(initial.json);
  assert.equal(obj.preview,true);
  assert.deepEqual(obj.batches[0].comparison,{reports:13,matching:13,sameReads:13});
  assert.equal(obj.batches[0].qualified,false);
  assert.equal(obj.batches[0].finished,373);
  assert.match(initial.html,/独立复算/);
  assert.match(initial.html,/向上取整/);
  assert.match(initial.html,/少于 100 轮/);
  for(const r of ref)assert.ok(!initial.html.includes(r.report)&&!initial.json.includes(r.report));
  assert.ok(!initial.html.includes('examples/'));
  await assert.rejects(buildPublication({},ref));
  await assert.rejects(buildPublication({interrupted:bytes},ref,{}));
  await assert.rejects(buildPublication({current:bytes},ref));
  await assert.rejects(buildPublication({interrupted:bytes,wrong:bytes} as any,ref));
  const changed=structuredClone(ref);
  changed[1]!.report='0'.repeat(64);
  const history=JSON.parse((await buildPublication({interrupted:bytes},changed)).json);
  assert.equal(history.batches[0].comparison.matching,12);
  assert.notDeepEqual(initial.json,JSON.stringify(history,null,2)+'\n');
  const short=bytes.subarray(0,bytes.indexOf(10,bytes.indexOf(10)+1)+1);
  const part=await buildPublication({interrupted:short},ref);
  assert.equal(JSON.parse(part.json).batches[0].comparison,null);
});

test('R412: concurrent output requests cannot replace a preview, missing seal and modified contents fail closed',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'service bundle '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const target=join(dir,'out');
  const page=await buildPublication({interrupted:bytes},ref);
  const results=await Promise.allSettled(Array.from({length:5},()=>stage(target,page)));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  await verifyOutputs(target,page);
  await assert.rejects(verifyOutputs(target,{...page,json:page.json+' '}));
  const json=join(target,'service-long.json');
  await writeFile(json,'test');
  await assert.rejects(verifyOutputs(target,page));
  await assert.rejects(stage(target,page));
  assert.equal(await readFile(json,'utf8'),'test');
  const broken=join(dir,'broken');
  await assert.rejects(stage(broken,page,async (path,content)=>{
    if(String(path).endsWith('.html'))throw Error('intentional write failure');
    await writeFile(path,content);
  }));
  await assert.rejects(readFile(join(broken,'checksums.json')));
  await assert.rejects(verifyOutputs(broken,page));
});
