import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {loadReference} from './operator-roundtrip-reference.ts';
import {checkRoundTrip} from './check-rehearsal.ts';
import {scenarios} from './confirmation.ts';

const keys={missed:'94e1c9311d8d6761ec1e2a76d8e28fe4f01166ea8c23c742a02129c0b3c03f4b',restored:'3bc5d69647271cfed547231869c72fb6b617f937f1dc5b4a42b8e4e94c992a16'};
const releases=['11b3fe28871e41af7d0114b068d6e8854eff9bf6a0b56f47aee54359fcd6c555',
  '25a534583755f325f444fa93b4883bc020863411a4ffa691ba13eda72cfc5cdb'];
type Rows=Awaited<ReturnType<typeof loadReference>>['rows'];
type Run=Parameters<typeof checkRoundTrip>[0];
type Session=Omit<Run,'events'|'failures'>&{events:Array<Run['events'][number]&{profile:number;scenario:string}>;
  failures:{id:string;message:string}[]};

export function checkRegression(before:Session,after:Session,rows:Rows){
  assert.equal(rows.length,288);
  const ordered=rows.toSorted((a,b)=>a.label.profile-b.label.profile||
    scenarios.indexOf(a.label.scenario)-scenarios.indexOf(b.label.scenario));
  const repeated=ordered.filter(row=>new Set(row.default.reads).size<row.default.reads.length);
  const missing=repeated.map(row=>row.label.caseId);
  const rechecks=repeated.reduce((n,r)=>n+r.default.reads.length-new Set(r.default.reads).size,0);
  assert.deepEqual([repeated.length,rechecks],[23,35]);
  assert.deepEqual([before.startHash,before.finishHash,before.step,before.planned,before.passed],
    [releases[0],releases[0],3000,288,265]);
  assert.deepEqual(before.failures.map(f=>f.id),missing);
  for(const f of before.failures){
    assert.match(f.message,/^locator\.waitFor: Timeout 10000ms exceeded\./);
    assert.ok(f.message.includes('#report-link[href="/api/runs/run-')&&f.message.includes('/report"]'));
  }
  assert.equal(after.step,3000);
  checkRoundTrip(after,rows,releases[1]!);
  const unchanged=ordered.filter(row=>!missing.includes(row.label.caseId));
  assert.equal(unchanged.length,before.events.length);
  assert.equal(before.events.filter(e=>e.matchedReference).length,before.matchedReference);
  const projection=(session:Session)=>session.events.map(e=>
    [e.profile,e.scenario,e.id,e.reads,e.predictionDigest,e.decision,e.matchedReference]);
  const expected=(records:Rows)=>records.map(({label:l,digest,default:d})=>
    [l.profile,l.scenario,l.caseId,d.reads.length,digest,d.decision,d.decision===l.primary]);
  assert.deepEqual(projection(before),expected(unchanged));
  assert.deepEqual(projection(after),expected(ordered));
  const restored=after.events.filter(e=>missing.includes(e.id)).length;
  assert.equal(restored,before.failures.length);
  return {inputs:rows.length,previouslyShown:before.passed,unavailable:before.failures.length,rechecks,
    previousUnaffected:unchanged.length,restored,replayed:after.events.length};
}
export async function archived(override:Partial<Record<keyof typeof keys,Buffer>>={}){
  async function session(name:keyof typeof keys){
    const data=override[name]??await readFile(new URL('../eval/archive/attempt-consistency/'+name+'.json',import.meta.url));
    assert.equal(hash('sha256',data),keys[name]);
    return JSON.parse(data.toString());
  }
  return checkRegression(await session('missed'),await session('restored'),(await loadReference()).rows);
}
if(import.meta.main){
  assert.deepEqual(process.argv.slice(2),['--check']);
  console.log(await archived());
}
