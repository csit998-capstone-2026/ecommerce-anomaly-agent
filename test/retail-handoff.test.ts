import assert from 'node:assert/strict';
import test from 'node:test';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {auditFile} from '../scripts/retail/handoff.ts';

test('W30: larger-than-release data uses separate private regular files and cleans up after good, rejected or missing auditors',async t=>{
  const root=await mkdtemp(join(tmpdir(),'retail handoff '));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const program=join(root,'verify sales.py');
  await writeFile(program,`import json,sys,os,stat
s=os.fstat(0)
assert stat.S_ISREG(s.st_mode)
assert not (s.st_mode & 0o077)
v=json.load(sys.stdin)
assert v['key']==sys.argv[1]
assert len(v['large'])==950000
print('verified')
`);
  const text=(key:string)=>JSON.stringify({key,large:'测'.repeat(950000)});
  await Promise.all(['a','b'].map(k=>auditFile(program,k,text(k),root)));
  assert.deepEqual(await readdir(root),['verify sales.py']);
  await assert.rejects(auditFile(program,'bad',text('c'),root),/Independent/);
  await assert.rejects(auditFile(join(root,'missing.py'),'bad',text('d'),root),/Independent/);
  assert.deepEqual(await readdir(root),['verify sales.py']);
});
