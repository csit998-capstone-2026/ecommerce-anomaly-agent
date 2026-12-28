import assert from 'node:assert/strict';
import {test} from 'node:test';
import {lstat,mkdir,mkdtemp,readFile,readdir,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {acceptance,isolated,runStage,snapshot} from '../scripts/verify-clean.ts';

async function sample(t:{after:(fn:()=>Promise<void>)=>unknown}){
  const root=await mkdtemp(path.join(tmpdir(),'998 verification '));
  t.after(()=>rm(root,{recursive:true,force:true}));
  for(const name of ['src/demo.ts','eval/results/mock-v1.json','data/mock-v1/files/example.json',
    'data/local/bills.json','data/unrelated/do-not-import.json','src/.dev/demo.ts','.env','docs/.env',
    'dist/user.csv','package.json','package-lock.json','node_modules/x/index.js','test/file.test.ts','e2e/page.test.ts']){
    await mkdir(path.dirname(path.join(root,name)),{recursive:true});
    await writeFile(path.join(root,name),name.endsWith('.json')?'{}':'x');
  }
  return root;
}

test('independent workspaces share no outputs, one fails, both clean up and leave original files intact',async t=>{
  const root=await sample(t),before=await snapshot(root);
  const dirs=new Set<string>(),both=Promise.withResolvers<void>();
  const runs=await Promise.allSettled(['a','b'].map((id)=>isolated(root,async dir=>{
    dirs.add(dir);
    if(dirs.size===2)both.resolve();
    await Promise.race([both.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('second copy never started')),3000).unref())]);
    const file=path.join(dir,'eval/results/mock-v1.json');
    await writeFile(file,id);
    assert.equal(await readFile(file,'utf8'),id);
    for(const f of ['.env','data/local','data/unrelated','src/.dev','docs/.env','node_modules','dist'])
      await assert.rejects(lstat(path.join(dir,f)),{code:'ENOENT'});
    if(id==='a')throw Error('failure in first copy');
    return id;
  })));
  assert.equal(dirs.size,2);
  assert.equal(runs[0].status,'rejected');
  assert.match(runs[0].reason.message,/failure in first copy/);
  assert.deepEqual(runs[1],{status:'fulfilled',value:'b'});
  assert.deepEqual(await snapshot(root),before);
  assert.deepEqual(await readdir(path.join(root,'dist')),['user.csv']);
});

test('a modified, removed or newly added source invalidates a running acceptance',async t=>{
  for(const action of ['change','delete','new']){
    const root=await sample(t);
    await assert.rejects(isolated(root,async dir=>{
      const file=path.join(root,'src/demo.ts');
      assert.equal(await readFile(path.join(dir,'src/demo.ts'),'utf8'),'x');
      if(action==='delete')await rm(file);
      else await writeFile(action==='change'?file:path.join(root,'src/second.ts'),'y');
    }),/changed/);
    assert.deepEqual(await readdir(path.join(root,'dist')),['user.csv']);
  }
});

test('workspace and input links cannot pull in operator data',async t=>{
  for(const name of ['src/file.ts','src/other','data/mock-v1/out','dist']){
    const root=await sample(t);
    if(name==='dist')await rm(path.join(root,name),{recursive:true});
    const file=name.endsWith('.ts');
    await symlink(path.join(root,'data/local',file?'bills.json':''),path.join(root,name),file?'file':'dir');
    await assert.rejects(isolated(root,async()=>assert.fail('should not run')),/link|directory/);
    assert.equal(await readFile(path.join(root,'data/local/bills.json'),'utf8'),'{}');
  }
});

test('both modes preserve the stage order and stop at the first failed child',async t=>{
  const root=await sample(t);
  for(const full of [true,false]){
    let names:string[]=[];
    const stages=await acceptance(root,full,async(_dir,stage,args)=>{
      names.push(stage);
      if(stage==='unit'||stage==='browser')assert.ok(args.includes('--test-concurrency=2'));
    });
    assert.deepEqual(names,['unit','basic',full?'extended':'mock','browser']);
    assert.deepEqual(stages,names);
    names=[];
    await assert.rejects(acceptance(root,full,async(_dir,name)=>{
      names.push(name);if(name==='basic')throw Error('basic');
    }),/basic/);
    assert.deepEqual(names,['unit','basic']);
  }
  await assert.rejects(runStage(root,'nonzero',['-e','process.exit(42)']),/nonzero.*42/);
  await assert.rejects(runStage(root,'interrupted',['-e',"process.kill(process.pid,'SIGTERM')"]),/interrupted.*(SIGTERM|[1-9])/);
  await runStage(root,'success',['-e','process.exit(0)']);
});

test('npm and CI use the clean paths and check delivery before re-evaluation',async()=>{
  const pkg=JSON.parse(await readFile('package.json','utf8'));
  assert.equal(pkg.scripts.verify,'node scripts/verify-clean.ts');
  assert.equal(pkg.scripts['verify:full'],'node scripts/verify-clean.ts --full');
  assert.equal(pkg.scripts['check:release'],'node scripts/check-release.ts');
  const workflow=await readFile('.github/workflows/acceptance.yml','utf8');
  assert.match(workflow,/npm run check:release[\s\S]+npm run verify:full/);
});

test('F119: include the published copy digest in isolated input identity, never local backups or arbitrary private checksums',async t=>{
  const root=await sample(t),file='eval/results/desk-copies.sha256';
  const local='data/local/copies/batch';
  await mkdir(path.join(root,local),{recursive:true});
  for(const rel of [file,'eval/results/desk-copies.ndjson','docs/customer.sha256',local+'/manifest.json',local+'/followup.sqlite'])
    await writeFile(path.join(root,rel),'original');
  const id=await snapshot(root);
  await isolated(root,async dir=>{
    for(const rel of [file,'eval/results/desk-copies.ndjson'])assert.equal(await readFile(path.join(dir,rel),'utf8'),'original');
    for(const rel of ['docs/customer.sha256','data/local'])await assert.rejects(lstat(path.join(dir,rel)),{code:'ENOENT'});
  });
  await writeFile(path.join(root,file),'changed');
  assert.notEqual(id,await snapshot(root));
});
