import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,open} from 'node:fs/promises';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {measure} from './desk-study/live.ts';
import {locked,readLog,type Mode} from './desk-study/review.ts';

const sha=(v:string|Buffer)=>hash('sha256',v);
export async function identity(){
  const paths=['specs/003-operator-followup/capacity.md','package-lock.json','examples/two-price-gaps.json',
    ...['model','ledger','server','start','public'].map(f=>'scripts/followup/'+f+'.ts'),
    ...['client','live','review','worker'].map(f=>'scripts/desk-study/'+f+'.ts'),
    'scripts/desk-study.ts','test/desk-capacity.test.ts','e2e/desk-capacity.test.ts'];
  const files=Object.fromEntries(await Promise.all(paths.map(async p=>[p,sha(await readFile(p))])));
  const engine=(await sourceSnapshot()).sourceSha256;
  return {files,engine,digest:sha(JSON.stringify({files,engine}))};
}
const file=(mode:Mode)=>'eval/results/desk-'+mode+'.ndjson';
async function record(mode:Mode,stamp:string){
  const handle=await open(file(mode),'wx',0o600);
  let done=0;
  try{
    await measure(mode,stamp,async text=>{
      await handle.writeFile(text,'utf8');
      await handle.sync();
      if(done>0&&done%25===0)console.log(mode,done,'items');
      done++;
    });
  }finally{await handle.close()}
}
export async function review(mode:Mode){
  const {digest}=await identity();
  return readLog(await readFile(file(mode),'utf8'),digest,mode);
}
async function run(cmd:string){
  assert.ok(['--identity','--record','--capacity','--progress','--check','--check-capacity'].includes(cmd));
  const mode=cmd.endsWith('capacity')?'capacity':'long';
  const stamp=await identity();
  if(cmd==='--identity'){console.log(JSON.stringify(stamp));return}
  if(cmd==='--record'||cmd==='--capacity')await record(mode,stamp.digest);
  const result=await review(mode);
  console.log(JSON.stringify(result));
  assert.equal((await identity()).digest,stamp.digest);
  if(cmd!=='--progress'){
    if(mode==='long')locked(result);
    else assert.equal(result.status,'complete');
  }
}
if(import.meta.main){
  assert.equal(process.argv.length,3);
  try{await run(process.argv[2]!)}
  catch(e){
    const reason=(e as {code?:string}).code;
    console.error(reason==='EEXIST'?'已有该轮原始记录，请使用检查命令。':
      '本轮台账验证未通过。请保留现有记录并检查停止位置。');
    process.exitCode=1;
  }
}
