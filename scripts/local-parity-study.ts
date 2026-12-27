import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {selection} from './workbench-study.ts';
import {engineBundle} from './standalone/build.ts';
import {workerSource,buildPage} from './standalone-site.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {saveOnce} from './market-study.ts';
import {digest,questions} from './local-parity/compare.ts';
import {comparePaths,verifyReceipt} from './local-parity/run.ts';

const resultPath='eval/results/local-parity.json';
const schema='local-parity-v1';
export async function signature(){
  const engine=await engineBundle('scripts/standalone/session.js');
  const paths=[...engine.files,'scripts/standalone/worker.js','scripts/standalone/build.ts',
    'scripts/workbench-study.ts','scripts/market/generate.ts','scripts/confirmation.ts',
    'scripts/local-parity-study.ts','scripts/local-parity/compare.ts','scripts/local-parity/run.ts',
    'scripts/local-parity/service.ts','scripts/local-parity/browser.ts',
    'data/uci-replay/daily.csv','package-lock.json','specs/008-local-agent/parity.md',
    'e2e/local-parity.test.ts','test/local-parity.test.ts'];
  const signed=await Promise.all(paths.sort().map(async k=>[k,hash('sha256',await readFile(k))]));
  return {questions:digest(questions),source:(await sourceSnapshot()).sourceSha256,
    worker:hash('sha256',await workerSource()),files:Object.fromEntries(signed)};
}

export function checkRun(record:any,source:Awaited<ReturnType<typeof signature>>){
  assert.equal(record.schema,schema,'schema mismatch');
  assert.deepEqual(record.stamp,source,'source changed');
  verifyReceipt(record);
}
if(import.meta.main){
  const mode=process.argv[2];assert.ok(process.argv.length===3&&['--check','--record','--reproduce'].includes(mode!));
  const stamp=await signature();
  assert.ok((await buildPage())===(await readFile('offline/diagnose.html','utf8')),'Rebuild offline page');
  const expected=mode==='--record'?null:await readFile(resultPath,'utf8');
  if(expected!==null)checkRun(JSON.parse(expected),stamp);
  let result;
  if(mode==='--check'){
    result=JSON.parse(expected!);
    const {receiptSha256}=await import('./local-parity/receipt.ts');
    assert.equal(hash('sha256',expected!),receiptSha256);
  }else{
    const rows=await comparePaths(await selection(),{status:(family,n)=>console.log(family,n)});
    result={schema,stamp,...rows};
    checkRun(result,await signature());
    if(expected===null)await saveOnce(resultPath,result);
    else assert.equal(hash('sha256',JSON.stringify(result)+'\n'),hash('sha256',expected));
  }
  console.log(mode,hash('sha256',await readFile(resultPath)),JSON.stringify(result.totals));
}
