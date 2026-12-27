import {readFile,open} from 'node:fs/promises';
import {hash} from 'node:crypto';
import assert from 'node:assert/strict';
import {editionFiles,type Edition} from './desk-origin/version.ts';
import {identity} from './desk-study.ts';
import {measure} from './desk-copies/experiment.ts';
import {reviewRows} from './desk-copies/results.ts';
const file='eval/results/desk-copies.ndjson';
const sha=(s:Buffer|string)=>hash('sha256',s);

export async function copyLock(edition:Edition='current'){
  const paths=['specs/003-operator-followup/copies.md','specs/003-operator-followup/copy-study.md',
    'scripts/desk-copies.ts','scripts/copy-study.ts',
    ...['files','audit','experiment','inside','results'].map(v=>'scripts/desk-copies/'+v+'.ts'),
    ...['test','e2e'].flatMap(dir=>['desk-copies','copy-study'].map(v=>dir+'/'+v+'.test.ts'))];
  const checked=await editionFiles(paths,edition);
  return sha(JSON.stringify([(await identity(edition)).digest,checked]));
}

export function validate(bytes:string,stamp:string,pin:string){
  assert.equal(sha(bytes),pin);
  return reviewRows(bytes,stamp,'observe');
}
async function run(cmd:string){
  assert.ok(['--stamp','--record','--check','--repeat'].includes(cmd));
  const edition=cmd==='--check'?'original':'current';
  const stamp=await copyLock(edition);
  if(cmd==='--stamp'){console.log(stamp);return}
  if(cmd==='--record'){
    const output=await open(file,'wx',0o600);
    try{
      await measure(stamp,'observe',async line=>{await output.writeFile(line);await output.sync()});
    }finally{await output.close()}
  }
  const bytes=cmd==='--repeat'?await measure(stamp,'observe'):await readFile(file,'utf8');
  const pinned=cmd==='--check'?(await readFile('eval/results/desk-copies.sha256','utf8')).trim():sha(bytes);
  const result=validate(bytes,stamp,pinned);
  assert.equal(await copyLock(edition),stamp);
  console.log(JSON.stringify({action:cmd,stamp,digest:pinned,result}));
}
if(import.meta.main){
  try{assert.equal(process.argv.length,3);await run(process.argv[2]!)}
  catch(e){
    console.error((e as {code?:string}).code==='EEXIST'?'已有记录，请单独复跑。':'副本过程未通过，请核对版本及已完成的观察记录。');
    process.exitCode=1;
  }
}
