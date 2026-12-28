import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {saveOnce} from './market-study.ts';
import {loadTrials} from './stock-study.ts';
import {analyze} from './stock-order/summary.ts';
import type {Row} from './stock-order/trial.ts';
const file='eval/results/stock-priority.json';
const encode=(x:unknown)=>JSON.stringify(x)+'\n';
const sha=(raw:string|Buffer)=>hash('sha256',raw);
export async function present(rows:Row[],input:string){
  assert.match(input,/^[a-f0-9]{64}$/);
  const paths=['scripts/stock-report.ts','scripts/stock-order/summary.ts','test/stock-summary.test.ts'];
  const source=Object.fromEntries(await Promise.all(paths.map(async name=>[name,sha(await readFile(name))])));
  return {schema:'stock-priority-v1',input,source,results:analyze(rows)};
}
export function assertSame(a:unknown,b:unknown){
  assert.equal(sha(encode(a)),sha(encode(b)));
}
if(import.meta.main){
  const flag=process.argv[2];assert.ok(process.argv.length===3&&['--record','--check'].includes(flag!));
  const {recorded}=await import('./stock-order/receipt.ts');
  const run=await loadTrials();
  const result=await present(run.rows,recorded);
  if(flag==='--record')await saveOnce(file,result);
  const saved=await readFile(file,'utf8');
  assert.equal(sha(saved),sha(encode(result)));
  assertSame(result,JSON.parse(saved));
  console.log(flag,sha(saved),run.service);
  console.log(result.results.intervals,result.results.gate);
}
