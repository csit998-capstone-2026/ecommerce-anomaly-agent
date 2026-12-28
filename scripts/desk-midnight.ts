import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {mkdir,open,readFile} from 'node:fs/promises';
import {editionFiles,type Edition} from './desk-origin/version.ts';
import {identity} from './desk-study.ts';
import {observe} from './day-check/live.ts';
import {audit,nextBoundary} from './day-check/audit.ts';

export async function signature(edition:Edition='current'){
  const paths=['specs/003-operator-followup/day-check.md','specs/003-operator-followup/current-view.md',
    'scripts/day-check/live.ts','scripts/day-check/audit.ts','scripts/desk-midnight.ts','scripts/desk-study.ts',
    'test/desk-midnight.test.ts','e2e/desk-midnight.test.ts',
    ...['index.html','desk.css','shared.css','app.js','rules.js','transport.js','views.js'].map(p=>'scripts/followup/ui/'+p)];
  const files=await editionFiles(paths,edition);
  return hash('sha256',JSON.stringify([(await identity(edition)).digest,files]));
}
export const file='dist/day-change.ndjson';
async function run(cmd:string){
  assert.ok(['--trial','--watch','--progress','--check'].includes(cmd));
  const digest=await signature();
  if(cmd==='--trial'){
    const lines:string[]=[];
    await observe('controlled',digest,async line=>{lines.push(line)});
    const report=audit(lines.join(''),digest,'controlled');
    console.log(JSON.stringify(report));
    assert.equal(report.status,'controlled');return;
  }
  if(cmd==='--watch'){
    nextBoundary(Date.now());await mkdir('dist',{recursive:true});
    const f=await open(file,'wx',0o600);
    try{
      await observe('natural',digest,async line=>{
        await f.writeFile(line);await f.sync();
        console.log(new Date().toISOString(),JSON.parse(line).stage);
      });
    }finally{await f.close()}
  }
  const result=audit(await readFile(file,'utf8'),digest,'natural');
  console.log(JSON.stringify(result));
  assert.equal(await signature(),digest);
  if(cmd!=='--progress')assert.equal(result.status,'complete');
}
if(import.meta.main){
  assert.equal(process.argv.length,3);
  try{await run(process.argv[2]!)}
  catch(e){
    console.error((e as {code?:string}).code==='EEXIST'?'试验记录已存在，请只读核对。':'请核对运行时间、浏览器和试验记录。');
    process.exitCode=1;
  }
}
