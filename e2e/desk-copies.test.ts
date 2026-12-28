import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {meter,packet,start,prefix,items,idempotent,ref,type Server} from '../scripts/desk-study/client.ts';

const run=promisify(execFile);
const script=fileURLToPath(new URL('../scripts/desk-copies.ts',import.meta.url));
const launch=async(root:string,...args:string[])=>{
  const code=`import {invoke}from ${JSON.stringify(new URL('../scripts/desk-copies.ts',import.meta.url).href)};
  const response=await invoke(process.cwd(),process.argv.slice(1));console.log(JSON.stringify(response))`;
  const result=await run(process.execPath,['--input-type=module','-e',code,'--',...args],{cwd:root,timeout:15000});
  const response=JSON.parse(result.stdout);
  assert.equal(response.code,0);assert.ok(!response.message.includes(root));
  return response.message;
};

test('F86–95: two independent live desk processes survive a separate snapshot and an offline recovery after losing the original runs',async t=>{
  const root=await mkdtemp(join(tmpdir(),'two-desk-writers-'));
  const servers=new Set<Server>();
  async function serve(dir:string){const s=await start(dir);servers.add(s);return s}
  t.after(async()=>{
    try{await Promise.allSettled([...servers].map(s=>s.stop()))}
    finally{await rm(root,{force:true,recursive:true})}
  });
  await mkdir(join(root,'data'));
  const a=await serve(root),b=await serve(root),m=meter(),raw=await packet();
  const first=await m.diagnose(a,raw,3);
  const form={owner:'准备',note:'仅测试',due:null};
  const create={path:prefix,key:randomUUID(),body:{...form,...ref(first)}};
  const ack=await m.send(a,create,201),id=ack.data.id;
  const before=await launch(root,'--backup');
  const one=await m.change(a,first,4),two=await m.change(a,one,5);
  const path=items(id),attach={path,key:randomUUID(),version:1,body:{...form,action:'attach',via:[ref(one)],...ref(two)}};
  await m.send(a,attach,201);
  const begin={path,key:randomUUID(),version:3,body:{...form,action:'start'}};
  await m.send(b,begin,201);
  const after=await launch(root,'--backup');
  assert.ok(before.includes('记录 1 条')&&after.includes('记录 4 条'));
  const copies=await readdir(join(root,'data/local/copies'));
  assert.equal(copies.length,2);
  const early=copies.find(v=>before.includes(v))!,late=copies.find(v=>after.includes(v))!;
  const current=(await m.call(a,path)).data.history;
  assert.deepEqual(current,(await m.call(b,path)).data.history);
  assert.equal((await m.call(a,'/api/runs')).data.count,3);
  for(const server of [a,b]){await server.stop();servers.delete(server)}
  await launch(root,'--verify',early);await launch(root,'--verify',late);
  for(const [copy,n] of [[early,1],[late,4]] as const){
    const out=await launch(root,'--recover',copy);
    const dirs=await readdir(join(root,'data/local/recovery'));
    const dest=dirs.find(entry=>out.includes(entry))!;
    const child=await serve(join(root,'data/local/recovery',dest));
    assert.equal((await m.call(child,'/api/runs')).data.count,0);
    assert.deepEqual((await m.call(child,path)).data.history,current.slice(0,n));
    assert.equal((await m.send(child,create,200)).data.revision,1);
    assert.equal((await m.send(child,{...create,body:{...create.body,note:'新的说明'}},409)).data.code,'KEY_CONFLICT');
    const receipt=await m.call(child,prefix+'/receipt',{},idempotent(attach.key),n===1?404:200);
    if(n===1)assert.equal(receipt.data.code,'UNKNOWN_RECEIPT');
    else{
      assert.equal(receipt.data.revision,3);assert.equal((await m.send(child,attach,200)).data.revision,3);
      assert.equal((await m.send(child,begin,200)).data.revision,4);
      await m.send(child,{...begin,key:randomUUID()},412);
    }
    await m.send(child,{path,version:n,key:randomUUID(),body:{...form,action:'note'}},201);
    assert.equal((await m.call(child,path)).data.history.length,n+1);
    await launch(root,'--verify',copy);
  }
  const reopened=await serve(root);
  assert.deepEqual((await m.call(reopened,path)).data.history,current);
});
test('F94: CLI rejects extra arguments, dispatch is pinned to each documented operation',async()=>{
  const p=await import('node:fs/promises');
  const commands=JSON.parse(await p.readFile('package.json','utf8')).scripts;
  for(const name of ['backup','verify','recover']){
    assert.equal(commands['desk:'+name],'node scripts/desk-copies.ts --'+name);
    await assert.rejects(run(process.execPath,[script,'--'+name,'invalid/secret/extra']),e=>{
      const err=e as any;
      return err.code===1&&!err.stdout&&!err.stderr.includes('secret')&&err.stderr.includes('desk:verify');
    });
  }
});
