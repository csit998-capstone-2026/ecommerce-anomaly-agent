import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {loadReference} from './operator-roundtrip-reference.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {applicationHash, rehearsalPlan} from './browser-rehearsal.ts';

type TimeRow={at:string;elapsedMs:number};
type HttpRun={initialSourceSha256:string;plannedRounds:number;intervalMs:number;successes:number;failures:unknown[];
  distinctCases:number;expiredChecks:number;rounds:(TimeRow & {round:number;retained:number})[]};
type BrowserRun={startHash:string;finishHash:string;finishedAt:string;planned:number;intervalMs:number;
  successes:number;failures:unknown[];runs:(TimeRow & ReturnType<typeof rehearsalPlan>[number] &
  {n:number;passed:boolean})[]};

function times(rows:TimeRow[],step:number) {
  const numbers=rows.map(r=>r.elapsedMs).sort((a,b)=>a-b);
  assert.ok(numbers.length&&numbers.every(v=>Number.isFinite(v)&&v>=0));
  const n=numbers.length;
  const moments=rows.map(r=>Date.parse(r.at));
  assert.ok(moments.every((t,i)=>Number.isFinite(t)&&(!i || t>=moments[i-1])));
  const span=moments[n-1]-moments[0];
  assert.ok(Number.isSafeInteger(step)&&step>=0&&span+1500>=(n-1)*step,'Recorded intervals are too short');
  return {first:rows[0].at,last:rows[n-1].at,total:n,spanMs:span,p50:numbers[Math.ceil(n*.50)-1],
    p95:numbers[Math.ceil(n*.95)-1],max:numbers[n-1]};
}

export function checkHttp(result:HttpRun,source:string) {
  assert.equal(result.initialSourceSha256,source,'Service source has changed');
  assert.deepEqual(result.failures,[]);
  assert.equal(result.distinctCases,6);
  assert.equal(result.rounds.length,result.plannedRounds,'Incomplete HTTP rounds');
  assert.equal(result.successes,result.rounds.length*6);
  assert.equal(result.expiredChecks,Math.max(0,result.successes-20));
  result.rounds.forEach((r,i)=>{
    assert.equal(r.round,i+1);
    assert.equal(r.retained,Math.min(20,(i+1)*6));
  });
  return {...times(result.rounds,result.intervalMs),tasks:result.successes,expired:result.expiredChecks};
}

export function checkBrowser(result:BrowserRun,expectedHash:string) {
  const plan=rehearsalPlan();
  assert.equal(result.finishHash,expectedHash,'Browser run still active or source changed');
  assert.equal(result.startHash,result.finishHash);
  assert.ok(Number.isFinite(Date.parse(result.finishedAt)));
  assert.deepEqual(result.failures,[]);
  assert.equal(result.planned,plan.length);
  assert.equal(result.runs.length,result.planned);
  assert.equal(result.successes,plan.length);
  result.runs.forEach(({n,sample,module,width,height,passed},i)=>{
    assert.equal(n,i+1);
    assert.ok(passed);
    assert.deepEqual({sample,module,width,height},plan[i]);
  });
  return times(result.runs,result.intervalMs);
}

type ReplayRun={startHash:string;finishHash:string;planned:number;step:number;passed:number;matchedReference:number;
  failures:unknown[];events:{id:string;decision:string;matchedReference:boolean;reads:number;at:string;ms:number;predictionDigest?:string}[]};
type Stored={digest?:string;label:{caseId:string;primary:string};default:{decision:string;reads:string[]}};
export function checkRoundTrip(result:ReplayRun,archive:Stored[],expectedHash:string) {
  assert.equal(result.startHash,expectedHash);
  assert.equal(result.finishHash,expectedHash);
  assert.equal(result.planned,archive.length);
  assert.equal(result.events.length,result.planned);
  assert.equal(result.passed,result.planned);
  assert.deepEqual(result.failures,[]);
  const remaining=new Map(archive.map(row=>[row.label.caseId,row]));
  let correct=0,reads=0;
  for(const item of result.events){
    const row=remaining.get(item.id);
    assert.ok(row,'Unknown or duplicate replay input');
    assert.equal(item.decision,row.default.decision);
    if(row.digest)assert.equal(item.predictionDigest,row.digest,'Prediction contents differ');
    assert.equal(item.reads,row.default.reads.length);
    assert.equal(item.matchedReference,item.decision===row.label.primary);
    if(item.matchedReference)correct++;
    reads+=item.reads;
    remaining.delete(item.id);
  }
  assert.equal(remaining.size,0);
  assert.equal(correct,result.matchedReference);
  return {...times(result.events.map(e=>({at:e.at,elapsedMs:e.ms})),result.step),correct,reads};
}

if(import.meta.main) {
  const historical=process.argv[2]==='--historical';
  if(process.argv[2]&&!historical)throw Error('Supported options: --historical');
  const locked:Record<string,string>={
    'confirmation-first':'c49a16fbd9d780d7a7f4ae4c0b60742974b9da5687376ec72bc9cbbf0c26482f',
    'endurance-release':'9ee204bdaa73c5f5b068bc709c6884e3f20a9a6436b74a249c6928e46a420ab7',
    'browser-rehearsal-release':'8259d6579fb75d56e2ff7c51b977e6ef284e6f8139f80178f649e23b6a255f25',
    'roundtrip-release':'20df1152d67da02098b57c915bc5a85484acbf2528bbb10d91a7e1116aaba23d',
  };
  const load=async (name:string)=>{
    const bytes=await readFile(new URL('../eval/results/'+name+'.json',import.meta.url));
    if(historical)assert.equal(hash('sha256',bytes),locked[name]);
    return JSON.parse(bytes.toString());
  };
  const tag=historical?'release':'operator';
  const source=historical?'3e758b0cb493e2c3749991b72e06ab0f1fade5b04c48a112151b62673a80ac80':(await sourceSnapshot()).sourceSha256;
  const application=historical?'555f08e671960c4dfc21c3d1a0a7f6c8eed97f5bdfff4bdf18229f6cefadf589':await applicationHash();
  const reference=historical?await load('confirmation-first'):await loadReference();
  const http=checkHttp(await load('endurance-'+tag),source);
  const browser=checkBrowser(await load('browser-rehearsal-'+tag),application);
  const roundTrip=checkRoundTrip(await load('roundtrip-'+tag),reference.rows,application);
  console.log(JSON.stringify({historical,http,browser,roundTrip,unit:'milliseconds per complete local batch or UI round'},null,2));

}
