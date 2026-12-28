import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

export async function statusModule(){
  const load=(key:string)=>readFile('scripts/desk-check/'+key,'utf8');
  const probe=(await load('probe.js')).replace(/^export /gm,'');
  const file=await load('live.js'),css=await load('live.css');
  assert.doesNotMatch(probe+file,/sessionStorage|localStorage|\.innerHTML|\bimport\s|eval\(|method:\s*['"]POST/i);
  return ['(()=>{',probe,file,'installLedgerCheck('+JSON.stringify(css)+');','})();',''].join('\n');
}
