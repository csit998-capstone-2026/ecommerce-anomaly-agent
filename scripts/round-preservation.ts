import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as csv from '../web/daily-csv.js';
import * as intake from '../web/intake.js';
import {replayRound} from './round-http.ts';
import {reviewDirection} from './direction/signal.js';
import {inspectReport} from './direction/artifact.js';
import {reviewWeek} from './rounds/week.js';
import {roundFiles} from './rounds/archive.js';
import {storeWeek} from './rounds/simulate.ts';

const files=roundFiles({inspectReport,reviewDirection,reviewWeek,csv,intake});
const sha=(s:string)=>hash('sha256',s);
const hex=(s:unknown)=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
type Entry={store:number;selection:number;versions:string[];digest:string;size:number;readPrice:boolean;full:number};
type Trial={
  confirmations:number;submissions:number;unique:number;shared:number;receipts:number;evicted:number;
  ledger:number;drained:boolean;reads:number;files:number;reports:number;singleDownloads:number;offlineReports:number;
  originalMatched:number;changed:number;changedRead:number;changedUnqueried:number;unchanged:number;rejected:number;
  minSize:number;maxSize:number;full:number;records:Entry[];
};

export function reviewPreservation(t:Trial){
  const n=t.confirmations;
  assert.ok(Number.isSafeInteger(n)&&n>0&&n<=240);
  assert.equal(t.drained,true);assert.equal(t.ledger,0);
  assert.equal(t.submissions,n*7);assert.equal(t.receipts,n);
  assert.equal(t.files,n*2);assert.equal(t.records.length,t.files);
  assert.equal(t.reports,n*6);assert.equal(t.singleDownloads,t.reports);assert.equal(t.offlineReports,t.reports);
  assert.equal(t.originalMatched,t.reports);assert.equal(t.unchanged,t.files*2);
  assert.equal(t.changed,t.files);assert.equal(t.changedUnqueried+t.changedRead,t.files);
  assert.equal(t.rejected,t.files*3);
  const ids=new Map<string,number>();
  for(const [k,r] of t.records.entries()){
    assert.equal(r.store,Math.floor(k/2));assert.equal(r.selection,k%2);
    assert.equal(r.versions.length,3);assert.equal(new Set(r.versions).size,3);
    assert.ok(Number.isInteger(r.size)&&r.size>0&&r.size<=3*1024*1024);
    assert.equal(typeof r.readPrice,'boolean');assert.ok(hex(r.digest));
    assert.ok(Number.isInteger(r.full)&&r.full>=0&&r.full<=3);
    for(const v of r.versions){
      assert.ok(hex(v));
      if(ids.has(v))assert.equal(ids.get(v),r.store);
      ids.set(v,r.store);
    }
  }
  assert.equal(t.minSize,Math.min(...t.records.map(r=>r.size)));
  assert.equal(t.maxSize,Math.max(...t.records.map(r=>r.size)));
  assert.equal(t.unique,ids.size);assert.equal(t.evicted,Math.max(ids.size-20,0));
  assert.equal(t.shared,t.submissions-t.unique);
  assert.equal(t.changedRead,t.records.filter(r=>r.readPrice).length);
  assert.equal(t.full,t.records.reduce((n,r)=>n+r.full,0));
  assert.ok(Number.isInteger(t.reads)&&t.reads>=2*ids.size);
  if(n===240)assert.deepEqual([t.unique,t.shared,t.evicted,t.reads],[1000,680,980,2030]);
}

// The controlled CSV generator emits only unquoted IDs, dates and numbers.
// Mutate the first price cell, leaving the reader unaware of the expected SKU.
function vary(csvText:string,sku:string){
  const lines=csvText.split('\n');
  assert.equal(lines[0]!.split(',')[7],'price');
  const i=lines.findIndex(v=>v.split(',')[2]===sku);
  assert.ok(i>0);
  const fields=lines[i]!.split(',');
  assert.match(fields[7]!,/^\d+$/);
  fields[7]=String(Number(fields[7])+1);lines[i]=fields.join(',');
  return lines.join('\n');
}

async function rejectChanges(text:string){
  let rejected=0;
  for(const modify of [
    (x:any)=>{x.data.selected=4}, // transport corruption with the original checksum
    (x:any)=>{x.data.rows[0].report.observations.find((v:any)=>v.metric==='units_sold').value++;
      x.sha256=sha(JSON.stringify(x.data))},
    (x:any)=>{x.data.rows[1].report.runId=x.data.rows[0].report.runId;x.sha256=sha(JSON.stringify(x.data))}
  ]){
    const record=JSON.parse(text);
    modify(record);
    await assert.rejects(files.decode(JSON.stringify(record)+'\n'));rejected++;
  }
  return rejected;
}

export async function preserve(n=240):Promise<Trial>{
  const temp=await mkdtemp(join(tmpdir(),'round-preservation-'));
  const receipts:string[][]=[];
  const records:Entry[]=[];
  let singleDownloads=0,offlineReports=0,originalMatched=0,changed=0,unchanged=0,rejected=0,changedRead=0,changedUnqueried=0;
  const path=(i:number)=>join(temp,i+'.json');
  try{
    const http=await replayRound(n,async(snapshot,base,store,selection)=>{
      assert.equal(store*2+selection,receipts.length);
      assert.equal(snapshot.selected,3);assert.equal(snapshot.rows.length,3);
      const original=[];
      for(const {report} of snapshot.rows){
        const response=await fetch(base+'/api/runs/'+report.runId+'/report',
          {signal:AbortSignal.timeout(10000),redirect:'error'});
        assert.equal(response.status,200);
        const bytes=await response.text();
        assert.equal(sha(bytes),sha(JSON.stringify(report)));
        original.push(sha(bytes));singleDownloads++;
      }
      const saved=await files.encode(snapshot);
      assert.deepEqual(saved,await files.encode(snapshot));
      await writeFile(path(receipts.length),saved.text,{flag:'wx',mode:0o600});
      receipts.push(original);
    });
    assert.equal(http.drained,true);
    assert.equal(receipts.length,2*n);
    // From this point the temporary server and SQLite directory no longer exist.
    for(const [i,original] of receipts.entries()){
      const store=Math.floor(i/2),selection=i%2;
      const raw=await readFile(path(i));
      const doc=await files.read(new File([raw],'archive.json'));
      const source=storeWeek('confirmation',store).mix.text;
      assert.equal(sha(source),http.rows[store]!.hash);
      assert.equal(doc.rows.length,3);assert.equal(doc.selected,3);
      assert.deepEqual(doc.rows.map(r=>r.sku),http.rows[store]!.orders[selection]);
      const normalized=[];
      for(const [j,row] of doc.rows.entries()){
        const report=row.report;
        assert.equal(sha(JSON.stringify(report)),original[j]);offlineReports++;
        const {runId,...reproducible}=report;
        assert.match(runId,/^run-/);
        normalized.push(reproducible);
      }
      const comparison=await files.compare(doc,new File([source],'original.csv'));
      assert.deepEqual(comparison,['same','same','same']);originalMatched+=comparison.length;
      const readPrice=doc.rows[0]!.report.queriedMetrics.includes('price');
      const modified=vary(source,doc.rows[0]!.sku);
      const second=await files.compare(doc,new File([modified],'edited.csv'));
      assert.deepEqual(second,['different','same','same']);
      changed++;unchanged+=2;
      if(readPrice)changedRead++;else changedUnqueried++;
      rejected+=await rejectChanges(raw.toString('utf8'));
      records.push({store,selection,versions:doc.rows.map(r=>r.report.inputVersion),
        digest:sha(JSON.stringify(normalized)),size:raw.length,readPrice,full:doc.rows.filter(r=>r.full).length});
      if(n===240&&(i+1)%80===0)console.log(i+1,'files read offline');
    }
    const result={confirmations:n,submissions:http.submitted,unique:http.accepted,shared:http.shared,
      receipts:http.receipts,evicted:http.evicted,ledger:http.ledger,drained:http.drained,reads:http.reads,
      files:records.length,reports:records.reduce((n,r)=>n+r.versions.length,0),singleDownloads,offlineReports,
      originalMatched,changed,changedRead,changedUnqueried,unchanged,rejected,
      minSize:Math.min(...records.map(r=>r.size)),maxSize:Math.max(...records.map(r=>r.size)),
      full:records.reduce((n,r)=>n+r.full,0),records};
    reviewPreservation(result);
    return result;
  }finally{await rm(temp,{recursive:true,force:true})}
}

if(import.meta.main){
  const option=process.argv[2];
  assert.ok(process.argv.length===3&&['--record','--check','--reproduce'].includes(option!));
  const path='eval/results/rounds-preservation.json';
  const result:Trial=option==='--check'?JSON.parse(await readFile(path,'utf8')):await preserve();
  reviewPreservation(result);assert.equal(result.confirmations,240);
  const bytes=JSON.stringify(result,null,2)+'\n';
  assert.equal(sha(bytes),'dbb0e703b2982e36de246f381e6c92e25e4c03653294e0f4d99fa03c32bb5f5e');
  if(option==='--record')await writeFile(path,bytes,{flag:'wx'});
  assert.equal(sha(await readFile(path,'utf8')),sha(bytes));
  const {records,...summary}=result;
  console.log(summary,sha(bytes));
}
