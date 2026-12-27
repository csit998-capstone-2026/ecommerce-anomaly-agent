import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {checkSessions,decodeRecord,spacing,review} from '../scripts/operator-records.ts';

test('R490–491: intervals are measured from the actual start, distinguish jitter, and reject non-moments',()=>{
  const stamps=(times:number[])=>times.map(t=>({at:new Date(t+12345678).toISOString()}));
  assert.deepEqual(spacing(stamps([0,2997,6004,9000]),3000),{minGapMs:2996,maxGapMs:3007,maxDriftMs:4});
  for(const times of [[0],[0,0,3],[1,30,21]])assert.throws(()=>spacing(stamps(times),3000));
  assert.throws(()=>spacing([...stamps([1]),{at:'Dec 05, 2030'}],3000));
  assert.throws(()=>spacing(stamps([0,3000]),0));
});

const load=(key:string)=>readFile(new URL('../eval/results/'+key+'-operator.json',import.meta.url));
test('R486–494: each commitment is tied to its own bytes and its complete operational plan',async()=>{
  const report=await review();
  assert.deepEqual([report.http.total,report.http.tasks,report.http.expired],[121,726,706]);
  assert.deepEqual([report.browser.total,report.browser.reloads,report.browser.combinations],[160,20,160]);
  assert.deepEqual([report.imports.total,report.imports.profiles,report.imports.scenarios],[288,24,12]);
  for(const part of [report.http,report.browser,report.imports]){
    assert.ok(part.p50>0&&part.p50<=part.p95&&part.p95<=part.max);
    assert.ok(part.minGapMs>0&&part.minGapMs<=part.maxGapMs&&part.maxDriftMs>=0);
  }
  for(const name of ['endurance','browser-rehearsal','roundtrip'] as const){
    const bytes=await load(name);
    assert.doesNotThrow(()=>decodeRecord(name,bytes));
    assert.throws(()=>decodeRecord(name,Buffer.concat([bytes,Buffer.from('\n')])));
  }
});
test('R491–493: reordering, relabelling the same score, wrong schedule and missing observations fail without file pins',async()=>{
  const fresh=async()=>Promise.all(['endurance','browser-rehearsal','roundtrip'].map(async key=>JSON.parse((await load(key)).toString())));
  const [http,screen,imports]=await fresh();
  const verify=async(fn:(a:typeof http,b:typeof screen,c:typeof imports)=>void)=>{
    const [a,b,c]=structuredClone([http,screen,imports]);
    fn(a,b,c);
    await assert.rejects(checkSessions(a,b,c));
  };
  await verify(a=>a.rounds[50].heapMiB=-1);
  await verify(a=>{a.plannedRounds--;a.rounds.pop();a.expiredChecks-=6;a.successes-=6});
  await verify(a=>a.intervalMs=1);
  await verify((_,b)=>b.runs[1].reload=true);
  await verify((_,b)=>b.finishedAt=b.startedAt);
  await verify((_,b)=>b.runs[1].at=b.runs[0].at);
  await verify((_,b)=>b.runs[0].height=200);
  await verify((_,b)=>b.startHash=b.finishHash='0'.repeat(64));
  await verify((_,b,c)=>c.browser=b.chromium+'-unpaired');
  await verify((_,b,c)=>c.events[0].scenario='B');
  await verify((_,b,c)=>c.events[0].profile=2);
  await verify((_,b,c)=>c.events[0].predictionDigest='0'.repeat(64));
  await verify((_,b,c)=>{
    const a=c.events[0],x=c.events[1];
    c.events[0]={...x,at:a.at};c.events[1]={...a,at:x.at};
  });
});
