import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {parseUniqueJson} from '../src/runtime/input-format.ts';
import {inspectSoak} from './inspect-soak.ts';
import {signature,summarizeSoak} from './operator-soak.ts';

type Wave=Parameters<typeof summarizeSoak>[0][number];
export const trialKeys=['interrupted','repeat','guarded','before','current'] as const;
export type Trial=typeof trialKeys[number];
const stamps={
  interrupted:'2026-12-26T20:03:29.981Z',repeat:'2026-12-27T04:41:48.837Z',
  guarded:'2026-12-27T04:48:11.795Z',before:'2026-12-27T06:03:54.540Z',
  current:'2026-12-27T08:17:31.494Z',
};
// The entire ordered source list and its recorded program digest. Old trials are never checked as the current release.
const repeat='24ab2a1d80a68e1b4d79fc4868ead93b50704156c09001b5d1d24ac185fbbf7d';
const versions={interrupted:repeat,repeat,guarded:'4b462d77ee1a48bda6ece6fd6d9bae4d23f019e87ff969b8b67ea86fba5214b6',
  before:'3db432c69e1c325c65809c0b001aa7062ecc865a10c7d96b1dff6b68335d38e3',
  current:'95b847187a6c75bedd67b80c238e6b2a1a0ee04b65d8242141ade7beb9070ef9'};
export const modes=['complete','cancel','error','inconsistent','timeout'] as const;
export function quantiles(values:number[]){
  if(!values.length)return null;
  const sorted=values.toSorted((a,b)=>a-b);
  assert.ok(sorted.every(Number.isFinite));
  const at=(q:number)=>sorted[Math.ceil(q*sorted.length)-1]!;
  return {min:sorted[0]!,p50:at(.5),p95:at(.95),p99:at(.99),max:sorted.at(-1)!};
}
export function pairedQuarters(points:{id:string;ms:number}[]){
  const window=Math.floor(points.length/4);
  const collect=(offset:number)=>{
    const m=new Map<string,number[]>();
    for(const row of points.slice(offset,offset+window)){
      if(!m.has(row.id))m.set(row.id,[]);
      m.get(row.id)!.push(row.ms);
    }
    return m;
  };
  const a=collect(0),b=collect(points.length-window),deltas:number[]=[];
  for(const [k,values] of a)if(b.has(k))deltas.push(quantiles(b.get(k)!)!.p50-quantiles(values)!.p50);
  return {window,common:deltas.length,firstOnly:a.size-deltas.length,lastOnly:b.size-deltas.length,delta:quantiles(deltas)};
}

export function checkReads(rows:Wave[]){
  let total=0,jobs=0,probe=0;
  const reference=new Map<number,number>();
  for(const [i,row] of rows.entries()){
    const c=row.counts,d=row.direct;
    assert.equal(c.repairs+c.blocked+c.revisions,0);
    assert.equal(d.timedOut+d.disconnected+d.shutDown,0);
    const admitted=c.reads-jobs;
    const sync=row.adapters-total-admitted;
    assert.ok(Number.isSafeInteger(sync)&&sync>=2&&sync<=6);
    assert.equal(reference.get(row.source)??sync,sync);
    reference.set(row.source,sync);
    if(row.renew)assert.ok(probe>0);
    const fullJobs=row.mode==='complete'||row.mode==='inconsistent'?3:2;
    assert.equal(admitted,fullJobs*sync+(row.renew?probe:0),'Read imbalance at wave '+(i+1));
    if(!probe||row.renew)probe=sync;
    jobs=c.reads;
    total=row.adapters;
  }
  return {total,jobs,direct:total-jobs};
}

function fields(entry:object,names:string){
  const keys=names.split(' ');
  assert.ok(Object.keys(entry).length===keys.length&&keys.every(key=>Object.hasOwn(entry,key)),'Unknown or missing measurement field');
}

function checkProbes(rows:Wave[],dual:boolean){
  let probe=rows[0]!;
  let minAge=Infinity,maxAge=0;
  for(const [i,r] of rows.entries()){
    fields(r,'index source mode at end waveMs renew renewAge responses calls rssMiB heapMiB activeAtEnd physicalPeak httpCounted httpRejected result counts direct peak adapters'+
      (dual?' tick rechecks endTick renewTickAge':''));
    fields(r.counts,'accepted revisions completed cancelled failed timedOut queueTimedOut replayed conflicts expiredKeys evictions rejected preconditionFailed reads repairs blocked');
    fields(r.direct,'active accepted completed failed rejected timedOut disconnected shutDown');
    for(const x of [r.waveMs,r.renewAge,r.adapters,...Object.values(r.counts),...Object.values(r.direct)])
      assert.ok(Number.isSafeInteger(x)&&x>=0,'Invalid counter');
    if(!i)assert.ok(!r.renew);
    if(!r.renew){
      assert.ok(r.at-probe.end<600500||(dual&&r.tick-probe.endTick<600500),'Expired probe did not run');
      continue;
    }
    assert.ok(r.renewAge>=600500&&r.at-r.renewAge>=probe.at&&r.at-r.renewAge<=probe.end);
    // Subtraction of two monotonic floating point values can lose a few microseconds.
    if(dual)assert.ok(r.tick-r.renewTickAge>=probe.tick-.001&&r.tick-r.renewTickAge<=probe.endTick+.001);
    minAge=Math.min(minAge,r.renewAge);
    maxAge=Math.max(maxAge,r.renewAge);
    probe=r;
  }
  return maxAge?{minAge,maxAge}:null;
}

export async function reviewTrial(trial:Trial,bytes:Buffer){
  assert.ok(trialKeys.includes(trial));
  const end=bytes.lastIndexOf(10);
  assert.ok(bytes.length<=32*1024*1024&&end>0);
  const [header,...lines]=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,end)).split('\n').map(parseUniqueJson);
  const dual=trial==='current'||trial==='guarded'||trial==='before';
  fields(header,'format node source options startedAt expectedKeyRetentionMs waveSize sources');
  assert.equal(header.format,dual?'998-soak-v3':'998-soak-v2');
  assert.equal(header.startedAt,stamps[trial]);
  assert.equal(header.node,'v24.15.0');
  assert.deepEqual(header.options,{rounds:2270,intervalMs:30000,localTokenizer:true});
  assert.equal(hash('sha256',JSON.stringify(header.source)),versions[trial]);
  if(trial==='current')assert.deepEqual(header.source,await signature());
  const footer=lines.length&&Object.hasOwn(lines.at(-1),'complete')?lines.pop():null;
  if(footer)fields(footer,footer.complete?'complete finishedAt rowsHash summary'+(dual?' timing':''):'complete finishedAt error');
  const rows=lines as Wave[];
  assert.ok(rows.length>0,'At least one complete measurement is needed');
  // A v2 process could write a complete footer before its separate interval check failed.
  // Preserve and authenticate that footer, but never credit it as a passing run.
  const originalTimingFailure=!dual&&footer?.complete===true&&rows.some((w,i)=>i&&w.at-rows[i-1]!.at<29990);
  const preview=originalTimingFailure?bytes.subarray(0,bytes.lastIndexOf(10,end-1)+1):bytes;
  const audit=inspectSoak(preview,dual?header.source:undefined);
  const s=audit.summary!;
  if(originalTimingFailure){
    assert.equal(bytes.length,end+1);
    assert.equal(rows.length,audit.planned);
    assert.ok(audit.early.length&&Date.parse(footer.finishedAt)>=rows.at(-1)!.end);
    assert.equal(hash('sha256',JSON.stringify(rows)),footer.rowsHash);
    assert.deepEqual(footer.summary,s);
  }
  const probes=checkProbes(rows,dual);
  const reads=checkReads(rows);
  const matrix=Array.from({length:13},()=>Array<number>(modes.length).fill(0));
  const elapsed=(row:Wave)=>dual?row.endTick-row.tick:row.end-row.at;
  for(const row of rows){
    matrix[row.source]![modes.indexOf(row.mode)]!++;
    assert.ok(row.httpRejected<=row.httpCounted);
    assert.ok(Number.isSafeInteger(row.heapMiB)&&Number.isSafeInteger(row.rssMiB));
  }
  function distribution(group:Wave[]){
    return {n:group.length,ack:quantiles(group.map(r=>r.waveMs)),elapsed:quantiles(group.map(elapsed)),
      rss:quantiles(group.map(r=>r.rssMiB)),heap:quantiles(group.map(r=>r.heapMiB))};
  }
  const durations=Object.fromEntries(modes.map(key=>[key,distribution(rows.filter(row=>row.mode===key))]));
  const drift=(measure:(r:Wave)=>number)=>pairedQuarters(rows.map(r=>({id:r.source+'/'+r.mode,ms:measure(r)})));
  const status={accepted:s.counters.accepted,completed:s.counters.completed,cancelled:s.counters.cancelled,
    failureModes:s.modes.error+s.modes.inconsistent+s.modes.timeout,renewals:s.renewals,
    concurrentCopies:rows.length*6,firstAccepted:rows.length,concurrentReplays:rows.length*5,
    afterEndReplays:rows.length,replayed:s.counters.replayed,http:s.responses,counted:s.httpCounted,
    rejectedHttp:s.httpRejected,directCompleted:s.direct.completed,directRejected:s.direct.rejected,
    peak:s.peak,physicalPeak:s.physicalPeak,idleChecks:s.idleChecks,evictions:s.counters.evictions};
  assert.equal(status.failureModes,s.counters.failed);
  assert.equal(status.concurrentReplays+status.afterEndReplays,status.replayed);
  assert.equal(status.counted+2*rows.length,status.http);
  const state=originalTimingFailure?'timing-failed':audit.state;
  return {trial,checksum:hash('sha256',bytes),version:header.source.digest as string,
    state,qualified:state==='closed'&&!audit.early.length&&!audit.longGaps&&!audit.timing?.longGaps,
    startedAt:audit.startedAt,firstAt:new Date(rows[0]!.at).toISOString(),lastAt:audit.lastAt,finished:audit.finished,planned:audit.planned,
    early:audit.early,longGaps:audit.longGaps,trailingBytes:audit.trailingBytes,clocks:audit.timing,
    maxGap:s.maxStartGapMs,elapsedMs:s.elapsedMs,matrix,combinations:s.cellsCovered,status,reads,probes,
    overall:distribution(rows),durations,paired:{ack:drift(r=>r.waveMs),elapsed:drift(elapsed),rss:drift(r=>r.rssMiB),heap:drift(r=>r.heapMiB)}};
}
export type Review=Awaited<ReturnType<typeof reviewTrial>>;
if(import.meta.main){
  const [key,file,...extra]=process.argv.slice(2);
  if(!key||!trialKeys.includes(key as Trial)||!file||extra.length)throw Error('Usage: node scripts/long-run-review.ts <trial> <file>');
  const report=await reviewTrial(key as Trial,await readFile(file));
  console.log(JSON.stringify(report,null,2));
  if(!report.qualified)process.exitCode=2;
}
