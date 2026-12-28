import {hash} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdir,open,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {isolated} from './verify-clean.ts';
import {originals,editionFiles} from './desk-origin/version.ts';
import {identity} from './desk-study.ts';
import {collect,validateRoot} from './media/run.ts';
import {closeSurvey,parse,validateTrial,type Mode} from './media/inspect.ts';

export async function signature(){
  const files=['scripts/media-observation.ts','scripts/verify-clean.ts','scripts/media/inspect.ts','scripts/media/run.ts',
    'test/media-observation.test.ts','e2e/media-observation.test.ts','specs/003-operator-followup/media-observation.md',
    'test/desk-journal.test.ts','scripts/desk-origin/sources.json'];
  const ids=[(await identity('original')).digest,(await identity()).digest,await editionFiles(files,'current')];
  return hash('sha256',JSON.stringify(ids));
}
export async function execute(mode:Mode,stamp:string,write:(line:string)=>Promise<void>,volume?:string){
  await validateRoot(mode,volume);
  assert.equal(await signature(),stamp);
  const old=await originals();
  await isolated(fileURLToPath(new URL('../',import.meta.url)),async dir=>{
    for(const [name,content] of Object.entries(old))await writeFile(join(dir,name),content);
    const legacy=await import(pathToFileURL(join(dir,'scripts/desk-study/client.ts')).href);
    await collect(mode,stamp,write,legacy.start,volume);
  });
  assert.equal(await signature(),stamp);
}
export const out=(mode:Mode)=>'dist/media-'+mode+'.ndjson';
if(import.meta.main){
  const [action,volume,...more]=process.argv.slice(2);
  assert.ok(action&&['--trial','--watch','--progress','--check','--check-trial','--identity'].includes(action));
  assert.ok(!more.length&&(action==='--watch'?!!volume:!volume));
  const stamp=await signature(),mode=action.endsWith('trial')?'trial':'watch';
  if(action==='--identity')console.log(stamp);
  else{
    if(action==='--watch'||action==='--trial'){
      await validateRoot(mode,volume);
      await mkdir('dist',{recursive:true});
      const f=await open(out(mode),'wx',0o600);
      try{
        await execute(mode,stamp,async s=>{
          await f.writeFile(s);await f.sync();
          const {kind,n,when}=JSON.parse(s).event;
          console.log(kind,n??when??'');
        },volume);
      }finally{await f.close()}
    }
    const path=action.startsWith('--check')?out(mode).replace('dist/','eval/results/'):out(mode);
    const r=parse(await readFile(path,'utf8'),stamp,mode);
    console.log(JSON.stringify(r));
    if(action!=='--progress')(mode==='watch'?closeSurvey:validateTrial)(r);
  }
}
