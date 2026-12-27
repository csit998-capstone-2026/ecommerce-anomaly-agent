import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,lstat,mkdir,symlink,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {launch,storageFolder,portOf} from '../scripts/followup/start.ts';

test('F14: opt-in only, loopback service, isolated folder, no path exposure or cross-origin access',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'followup-cli-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const pkg=JSON.parse(await readFile('package.json','utf8'));
  assert.equal(pkg.scripts.desk,'node scripts/followup/start.ts');
  assert.equal(pkg.scripts.demo,'node src/server.ts --local-tokenizer');
  assert.equal(portOf(undefined),4174);assert.equal(portOf('0'),0);
  for(const bad of ['','12a','1.2','-1',' 1','65536','1e3'])assert.throws(()=>portOf(bad));
  await mkdir(join(workspace,'data'));
  assert.equal(storageFolder(workspace),join(workspace,'data/local/followup'));
  const {base,shutdown}=await launch(workspace,0);
  t.after(()=>shutdown());
  assert.match(base,/^http:\/\/127\.0\.0\.1:\d+$/);
  const port=Number(new URL(base).port);
  const read=async(path:string,headers:Record<string,string>={})=>fetch(base+path,{headers,signal:AbortSignal.timeout(3000)});
  const doc=await read('/followup');
  assert.equal(doc.status,200);
  assert.match(await doc.text(),/跟进台账/);
  assert.match(doc.headers.get('content-security-policy')!,/frame-ancestors 'none'/);
  const bytes=await (await read('/')).text();
  assert.match(bytes,/followup\/bridge.js/);assert.ok(!bytes.includes(workspace));
  const p='/api/followup',h={'X-Followup':'1'};
  assert.equal((await read(p,h)).status,200);
  assert.equal((await read(p,{...h,origin:'http://127.0.0.1:9'})).status,403);
  assert.equal((await read(p,{...h,'sec-fetch-site':'cross-site'})).status,403);
  for(const path of ['/data/local/followup/followup.sqlite','/followup/server.ts','/followup/not-here','/followup/start.ts']){
    assert.equal((await read(path)).status,404);
  }
  assert.equal((await lstat(join(workspace,'data/local/followup/followup.sqlite'))).mode&0o077,0);
  await shutdown();
  const free=createServer();
  free.listen(port,'127.0.0.1');await once(free,'listening');free.close();
});
test('F14: refuse a linked local data directory without writing into it',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'followup-cli-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  await mkdir(join(workspace,'data'));await mkdir(join(workspace,'other'));
  await symlink(join(workspace,'other'),join(workspace,'data/local'));
  await assert.rejects(launch(workspace,0),/STORAGE_UNAVAILABLE/);
  assert.deepEqual(await readdir(join(workspace,'other')),[]);
});
