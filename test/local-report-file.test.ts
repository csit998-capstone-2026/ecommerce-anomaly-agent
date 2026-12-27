import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,readFile,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readLocal,privateFile,maximum,LocalError} from '../scripts/local-report-file.ts';

test('local review publishes exactly once under competing names, without partial output or leaked paths',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'handoff-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const target=join(dir,'经营复查.html');
  const payloads=Array.from({length:6},(_,i)=>String(i).repeat(1031576));
  const results=await Promise.allSettled(payloads.map(body=>privateFile(target,body)));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  for(const r of results)if(r.status==='rejected'){
    assert.ok(r.reason instanceof LocalError);
    assert.match(r.reason.message,/已存在/);assert.ok(!r.reason.message.includes(dir));
  }
  const accepted=payloads[results.findIndex(r=>r.status==='fulfilled')];
  assert.equal(await readFile(target,'utf8'),accepted);
  if(process.platform!=='win32'){
    assert.equal((await stat(target)).mode&0o077,0);
    const link=join(dir,'link');
    await symlink(target,link);
    await assert.rejects(privateFile(link,'replacement'),/已存在/);
    assert.equal(await readFile(target,'utf8'),accepted);
    await rm(link);
  }
  await assert.rejects(privateFile(join(dir,'large'),'中'.repeat(maximum/3+1)),/16 MiB/);
  await assert.rejects(privateFile(join(dir,'private','gone'),'abc'),LocalError);
  assert.deepEqual(await readdir(dir),['经营复查.html']);
});
test('local review disallows ambiguous bytes, repeated decoded field names, directories and oversize input',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'handoff-read-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await assert.rejects(readLocal(dir));
  const file=join(dir,'input.json');
  for(const s of ['{"id":1,"\\u0069d":2}',Buffer.from([0xff,0xfe]),Buffer.alloc(maximum+1)]){
    await writeFile(file,s);
    await assert.rejects(readLocal(file));
  }
  await writeFile(file,'\ufeff{"k":"标题"}');
  assert.deepEqual(await readLocal(file),{k:'标题'});
});
