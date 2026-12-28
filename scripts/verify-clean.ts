import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {lstat,mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const folders=new Set(['src','eval','test','e2e','scripts','docs','web','specs','offline','examples','data','.github']);
const datasets=new Set(['mock-v1','uci-replay','rehearsal']);
const files=new Set(['package.json','package-lock.json','README.md']);
const sources=/\.(?:md|ts|js|json|ndjson|csv|html|css|py)$/;
function include(parent:string,name:string){
  if(!parent)return folders.has(name)||files.has(name);
  if(name.startsWith('.')||name==='node_modules'||name==='dist'||name==='tmp')return false;
  if(parent==='data')return datasets.has(name);
  if(parent==='.github')return name==='workflows';
  if(parent==='.github/workflows')return name==='acceptance.yml';
  return true;
}

export async function snapshot(base:string,copyTo?:string){
  const hash=createHash('sha256');
  async function visit(parent:string){
    const dir=path.join(base,parent);
    for(const name of (await readdir(dir)).sort()){
      if(!include(parent,name))continue;
      const rel=path.posix.join(parent,name);
      const source=path.join(base,rel);
      const info=await lstat(source);
      if(info.isSymbolicLink())throw Error('Unexpected symbolic link in acceptance inputs: '+rel);
      if(info.isDirectory()){
        if(copyTo)await mkdir(path.join(copyTo,rel));
        await visit(rel);
        continue;
      }
      if(!info.isFile())throw Error('Unsupported acceptance input: '+rel);
      if(!sources.test(name)&&rel!=='.github/workflows/acceptance.yml'&&rel!=='eval/results/desk-copies.sha256')continue;
      const bytes=await readFile(source);
      hash.update(JSON.stringify([rel,bytes.length])).update(bytes);
      if(copyTo)await writeFile(path.join(copyTo,rel),bytes,{flag:'wx',mode:0o600});
    }
  }
  await visit('');
  return hash.digest('hex');
}

export async function isolated<T>(base:string,work:(dir:string,id:string)=>Promise<T>){
  const dist=path.join(base,'dist');
  await mkdir(dist,{recursive:true});
  const info=await lstat(dist);
  if(!info.isDirectory()||info.isSymbolicLink())throw Error('dist must be a directory, not a symbolic link');
  const dir=await mkdtemp(path.join(dist,'verify-'));
  try{
    const id=await snapshot(base,dir);
    if(await snapshot(dir)!==id||await snapshot(base)!==id)throw Error('Input changed while creating verification copy');
    const result=await work(dir,id);
    if(await snapshot(base)!==id)throw Error('Input changed during verification. Re-run after saving.');
    return result;
  }finally{
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}

export async function runStage(dir:string,name:string,args:string[]){
  const start=performance.now();
  console.log('▶',name);
  await new Promise<void>((resolve,reject)=>{
    const task=spawn(process.execPath,args,{cwd:dir,stdio:'inherit'});
    task.on('error',e=>reject(Error(name+' could not start',{cause:e})));
    task.on('close',(code,signal)=>code===0?resolve():reject(Error(name+' failed: '+(signal??code))));
  });
  console.log('✓',name,((performance.now()-start)/1000).toFixed(1)+'s');
}

export async function acceptance(dir:string,full:boolean,run=runStage){
  async function tests(folder:string){
    const files=(await readdir(path.join(dir,folder))).filter(f=>f.endsWith('.test.ts')).sort();
    if(!files.length)throw Error('No test files in '+folder);
    return ['--test','--test-concurrency=2',...files.map(f=>folder+'/'+f)];
  }
  const steps:[string,string[]][]=[
    ['unit',await tests('test')],
    ['basic',['eval/run.ts']],
    full?['extended',['scripts/reproduce.ts']]:['mock',['scripts/score-mock-bundle.ts']],
    ['browser',await tests('e2e')],
  ];
  for(const [name,args] of steps)await run(dir,name,args);
  return steps.map(([name])=>name);
}

if(import.meta.main){
  const flags=process.argv.slice(2);
  if(flags.length>1||(flags.length&&flags[0]!=='--full'))throw Error('Usage: node scripts/verify-clean.ts [--full]');
  const stages=await isolated(root,async(dir,id)=>{
    console.log('Isolated verification of',id);
    return acceptance(dir,flags[0]==='--full');
  });
  console.log('Inputs intact. Passed',stages.join(', '));
}
