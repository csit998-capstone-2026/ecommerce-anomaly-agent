import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {copyLock,validate} from './copy-study.ts';
import {identity} from './desk-study.ts';
import {readLog,percentile} from './desk-study/review.ts';
import {audit} from './day-check/audit.ts';
import {signature} from './desk-midnight.ts';
import {bias,methods} from './desk-contention/matrix.ts';
import {lock,parse} from './desk-contention.ts';

const sha=(s:string)=>hash('sha256',s);
const sri=(s:string)=>hash('sha256',s,'base64');
type Batch='capacity'|'repeat'|'contention'|'day'|'long'|'copies';
const pin:Partial<Record<Batch,string>>={
  copies:'caeb73d7bd15e2f4f9dda123481e0d6b3b62eff8b17e7d14141cbdc59b84f306',
  day:'00e9b2654cd3b7c736f77d47548fbc169d09de0ef3671441e9a9eea62b4b034c',
  repeat:'be5cbc923ab8e9baeddcf99762f15e3b1a919d9ad29ffbfa42629d05d95efac7',
  contention:'1f25a2383fe9bf7e8fe6a8c4b0a7fe1dd4940bb9ae82d5c26050962b80d64acb',
  capacity:'2f43aa4a70624e51c7002a0e85627b25324feff083a263f3f6ed6a480d8f24d2',
};
type Data=Partial<Record<Batch,string>>;
const path=(k:Batch)=>k==='repeat'?'eval/results/desk-repeat.json':'eval/results/'+(k==='day'?'day-change':'desk-'+k)+'.ndjson';
const keys=Object.keys(pin) as Batch[];
const from=(raw:string)=>raw.trimEnd().split('\n').map(l=>JSON.parse(l));
export function capacityView(raw:string,stamp:string,mode:'capacity'|'long'){
  const summary=readLog(raw,stamp,mode);
  assert.equal(summary.rows,500);
  assert.ok(['complete','timing-failed'].includes(summary.status));
  const samples=from(raw).slice(1).map(v=>v.event),footer=samples.pop()!;
  assert.equal(footer.verified,500);
  const rows=samples.map(({n,ms,start,requests,reads,reopens,busy,winner,events,closed,revision})=>
    ({n,ms,start,requests,reads,reopens,busy,winner,events,closed,revision}));
  const split=(include:boolean)=>{
    const x=rows.filter(r=>!!r.reopens===include).map(r=>r.ms);
    return {n:x.length,p50:percentile(x,.5),p95:percentile(x,.95),min:Math.min(...x),max:Math.max(...x)};
  };
  const stats={regular:split(false),restart:split(true),primary:rows.filter(r=>(r.n-1)%2===r.winner).length};
  return {summary,rows,stats,footer};
}
export function dayView(raw:string,stamp:string){
  const summary=audit(raw,stamp,'natural');
  assert.ok(['complete','timing-failed','functional-failed'].includes(summary.status));
  const records=from(raw);
  return {summary,samples:records.slice(1,5),unchanged:records[5].unchanged};
}

// The second run printed its aggregates and a digest. There is no second
// raw trace. Reconcile its block totals and keep its evidentiary status.
export function repeatView(data:any,signature:string){
  assert.equal(data.signature,signature);assert.equal(data.retention,'summary');assert.match(data.trace,/^[a-f0-9]{64}$/);
  assert.equal(data.n,480);assert.equal(data.byPair.length,5);
  assert.equal(data.totals.reads,8640);assert.equal(data.totals.checks,960);assert.equal(data.totals.tasks,1440);
  assert.ok(Number.isSafeInteger(data.totals.busy)&&data.totals.busy>=0&&data.totals.attempts>=9840+data.totals.busy);
  for(const key of methods){
    const parts=data.byPair.map((p:any)=>p[key]),roll=data.byMethod[key];
    for(const r of parts){
      assert.equal(r.n,24);
      for(const k of ['a','maker','receipt','first'])assert.ok(Number.isInteger(r[k])&&r[k]>=0&&r[k]<=24);
      const {toA,toB,same}=r.changed;
      assert.ok([toA,toB,same].every(x=>Number.isInteger(x)&&x>=0));assert.equal(toA+toB+same,12);
      assert.equal(r.receipt,12+toB-toA);
    }
    for(const k of ['n','a','maker','first','receipt'])assert.equal(roll[k],parts.reduce((n:number,v:any)=>n+v[k],0));
    for(const k of ['toA','toB','same'])assert.equal(roll.changed[k],parts.reduce((n:number,v:any)=>n+v.changed[k],0));
  }
  const {receipt,changed}=data.byMethod.now;
  assert.deepEqual(bias(receipt,changed.toA+changed.toB,methods.slice(1).map(k=>data.byMethod[k].receipt)),data.decision);
  return data;
}
export async function runs():Promise<Data>{
  return Object.fromEntries(await Promise.all(keys.map(async k=>[k,await readFile(path(k),'utf8')])));
}
export async function material(raw:Data){
  assert.deepEqual(Object.keys(raw).sort(),[...keys].sort());
  for(const k of keys)assert.equal(sha(raw[k]!),pin[k],k);
  const {digest}=await identity('original');
  const capacity=capacityView(raw.capacity!,digest,'capacity');
  const stamp=await lock('original');
  const contention=parse(raw.contention!,stamp,false);
  const repeat=repeatView(JSON.parse(raw.repeat!),stamp);
  const day=raw.day?dayView(raw.day,await signature('original')):null;
  const long=raw.long?capacityView(raw.long,digest,'long'):null;
  const copies={summary:validate(raw.copies!,await copyLock('original'),pin.copies!),rows:from(raw.copies!).slice(1,-1)};
  return {capacity,contention,day,long,repeat,copies};
}
type Result=Awaited<ReturnType<typeof material>>;
export function assemble(r:Result){
  const brief=(v:Result['capacity'])=>({...v.summary,stats:v.stats});
  return {input:pin,capacity:brief(r.capacity),contention:r.contention,repeat:r.repeat,copies:r.copies.summary,
    ...(r.day&&{day:{...r.day.summary,unchanged:r.day.unchanged}}),
    ...(r.long&&{long:brief(r.long)})};
}
export async function page(values:Result){
  const source=(f:string)=>readFile('scripts/ledger-display/'+f,'utf8');
  const css=await source('page.css');
  const code=(await source('page.js'))+'\nloadLedgerEvidence('+JSON.stringify(values).replaceAll('<','\\u003c') +','+JSON.stringify(pin)+');';
  assert.doesNotMatch(code,/<\/script|\.innerHTML|\bfetch\(|\bimport\s|\beval\s*\(|localStorage|sessionStorage/i);
  assert.doesNotMatch(css,/<\/style|@import|url\(/i);
  return (await source('page.html')).replace('%%SCRIPT_HASH%%',sri(code)).replace('%%CSS_HASH%%',sri(css))
    .replace('%%STYLES%%',()=>css).replace('%%CODE%%',()=>code);
}
if(import.meta.main){
  const mode=process.argv[2];
  assert.ok(process.argv.length===3&&['--check','--build'].includes(mode!));
  const raw=await runs(),v=await material(raw);
  const outputs={'eval/results/ledger-review.json':JSON.stringify(assemble(v),null,2)+'\n','offline/ledger-review.html':await page(v)};
  for(const [name,body] of Object.entries(outputs)){
    if(mode==='--build')await writeFile(name,body);
    assert.equal(sha(await readFile(name,'utf8')),sha(body),name);console.log(name,sha(body),Buffer.byteLength(body));
  }
  console.log('Capacity',v.capacity.summary.status,'Crossed',v.contention.n,'Calendar',v.day?.summary.status,'Long',v.long?.summary.status);
}
