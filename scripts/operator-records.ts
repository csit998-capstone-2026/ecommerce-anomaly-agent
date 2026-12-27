import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {checkBrowser,checkHttp,checkRoundTrip} from './check-rehearsal.ts';
import {loadReference} from './operator-roundtrip-reference.ts';
import {applicationHash} from './browser-rehearsal.ts';
import {scenarios} from './confirmation.ts';

const records={
  endurance:'cdc46bfead547ca6772afb01622b5099879132e127b0cb905ef7cdd502377cf1',
  'browser-rehearsal':'07c8fe3796b8406c271d678bcc6868608600ce9d5906814d602d8382754a69cf',
  roundtrip:'40d4acbf257ac4146dc70114d7682ad647e9c2b504a599874852994d40fa35db',
};
type Key=keyof typeof records;
type Stamp={at:string};
type Runtime={node:string};
type WithRows<T,K extends keyof T,Extra>=Omit<T,K>&{[P in K]:T[P] extends (infer R)[]?(R&Extra)[]:never};
type Http=Runtime&WithRows<Parameters<typeof checkHttp>[0],'rounds',{rssMiB:number;heapMiB:number}>&
  {synthetic:boolean;startedAt:string};
type Browser=Runtime&WithRows<Parameters<typeof checkBrowser>[0],'runs',{reload:boolean}>&
  {startedAt:string;chromium:string};
type Replay=Runtime&WithRows<Parameters<typeof checkRoundTrip>[0],'events',{scenario:string;profile:number}>&
  {synthetic:boolean;browser:string};
function milliseconds(at:string){
  const t=Date.parse(at);
  assert.ok(Number.isSafeInteger(t)&&new Date(t).toISOString()===at,'Expected an ISO UTC timestamp');
  return t;
}

export function spacing(rows:Stamp[],target:number){
  assert.ok(rows.length>1&&Number.isSafeInteger(target)&&target>0);
  const stamps=rows.map(r=>milliseconds(r.at));
  const gaps=stamps.slice(1).map((time,i)=>time-stamps[i]!);
  assert.ok(gaps.every(gap=>gap>0),'Replay order does not match start times');
  const drift=stamps.map((time,i)=>Math.abs(time-stamps[0]!-target*i));
  return {minGapMs:Math.min(...gaps),maxGapMs:Math.max(...gaps),maxDriftMs:Math.max(...drift)};
}
export function decodeRecord(key:Key,bytes:Buffer){
  assert.equal(hash('sha256',bytes),records[key],'Operator replay changed: '+key);
  return JSON.parse(bytes.toString());
}

export async function checkSessions(http:Http,browser:Browser,imports:Replay){
  const [source,app,reference]=await Promise.all([sourceSnapshot(),applicationHash(),loadReference()]);
  assert.match(http.node,/^v\d+\.\d+\.\d+$/);
  assert.match(browser.chromium,/^\d+(?:\.\d+){2,3}$/);
  assert.deepEqual([browser.node,imports.node,imports.browser],[http.node,http.node,browser.chromium]);
  assert.deepEqual([http.synthetic,imports.synthetic],[true,true]);
  assert.deepEqual([http.plannedRounds,http.intervalMs,browser.intervalMs,imports.step],[121,60000,7500,3000]);
  const service=checkHttp(http,source.sourceSha256);
  const screen=checkBrowser(browser,app);
  const roundtrip=checkRoundTrip(imports,reference.rows,app);
  assert.ok(milliseconds(http.startedAt)<=milliseconds(service.first));
  assert.ok(milliseconds(browser.startedAt)<=milliseconds(screen.first));
  assert.ok(milliseconds(browser.finishedAt)>=milliseconds(screen.last));
  for(const {rssMiB,heapMiB} of http.rounds)
    assert.ok(Number.isFinite(rssMiB)&&Number.isFinite(heapMiB)&&rssMiB>0&&heapMiB>0);
  browser.runs.forEach(({reload},i)=>assert.equal(reload,i%8===0));
  const combinations=new Set(browser.runs.map(r=>[r.sample,r.module,r.width,r.height].join('/'))).size;
  assert.equal(combinations,160);
  const labels=new Map(reference.rows.map(row=>[row.label.caseId,row.label]));
  imports.events.forEach(({id,profile,scenario},i)=>{
    const label=labels.get(id)!;
    assert.deepEqual([id,profile,scenario],[label.caseId,label.profile,label.scenario]);
    assert.equal(profile,1+Math.floor(i/scenarios.length));assert.equal(scenario,scenarios[i%scenarios.length]);
  });
  return {node:http.node,chromium:browser.chromium,source:source.sourceSha256,application:app,
    http:{...service,...spacing(http.rounds,http.intervalMs),targetMs:http.intervalMs,
      maxRssMiB:Math.max(...http.rounds.map(r=>r.rssMiB)),maxHeapMiB:Math.max(...http.rounds.map(r=>r.heapMiB))},
    browser:{...screen,...spacing(browser.runs,browser.intervalMs),targetMs:browser.intervalMs,
      reloads:browser.runs.filter(r=>r.reload).length,combinations},
    imports:{...roundtrip,...spacing(imports.events,imports.step),targetMs:imports.step,
      profiles:new Set(imports.events.map(e=>e.profile)).size,scenarios:scenarios.length}};
}
export async function review(){
  const load=async(key:Key)=>decodeRecord(key,await readFile(new URL('../eval/results/'+key+'-operator.json',import.meta.url)));
  const [http,browser,imports]=await Promise.all([load('endurance'),load('browser-rehearsal'),load('roundtrip')]);
  return checkSessions(http,browser,imports);
}
if(import.meta.main){
  assert.deepEqual(process.argv.slice(2),['--check']);
  console.log(JSON.stringify(await review(),null,2));
}
