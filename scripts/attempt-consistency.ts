import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {loadReference} from './operator-roundtrip-reference.ts';
import {checkBrowser,checkRoundTrip} from './check-rehearsal.ts';
import {scenarios} from './confirmation.ts';

const keys={screen:'0c4f453f321e338c944e4c2aa42c7cfde823cfc53ae40859bd7f134bf11276ca',missed:'94e1c9311d8d6761ec1e2a76d8e28fe4f01166ea8c23c742a02129c0b3c03f4b',restored:'3bc5d69647271cfed547231869c72fb6b617f937f1dc5b4a42b8e4e94c992a16'};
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
type BatchSet={version:string;totals:unknown;source:{application:string};groups:{batches:string[]}[]};
export function compareBatches(original:Buffer,latest:BatchSet){
  assert.equal(hash('sha256',original),'c7fbc224c7e8ecd90d3576bc9001e187b624f1b1eaf848896ef5509f81cf5da6');
  const first=JSON.parse(original.toString());
  assert.deepEqual([first.version,first.source.application,latest.version],['workbench-1',releases[1],'workbench-2']);
  assert.notEqual(latest.source.application,first.source.application);
  assert.deepEqual(latest.totals,first.totals);
  assert.deepEqual(latest.groups,first.groups);
  const n=latest.groups.reduce((sum,g)=>sum+g.batches.length,0);
  assert.equal(n,798);
  return n;
}

export async function archived(override:Partial<Record<keyof typeof keys,Buffer>>={}){
  async function session(name:keyof typeof keys){
    const data=override[name]??await readFile(new URL('../eval/archive/attempt-consistency/'+name+'.json',import.meta.url));
    assert.equal(hash('sha256',data),keys[name]);
    return JSON.parse(data.toString());
  }
  checkBrowser(await session('screen'),releases[1]!);
  return checkRegression(await session('missed'),await session('restored'),(await loadReference()).rows);
}
const screens={
  trial:{application:'7872745159b3f492803202ea1c0a192c15354511667e9a69c336172a5b6e5360',
    screen:'3dedae344b09a1b90698c062f610a763e6e172492d551df9acd9488798fbf1c9',
    import:'6b7dbd5e241234ce07f2e70a8a79c907d94c0e1ce84af8447a83154cd666291c',
    desk:'ec798d378a0fefe69741ef3cc845bf4f49893817844f14ec71dbce9a415e05f5'},
  physical:{application:'3fb59d06a0720670237601ce5341822dd927bace5dc601ebab57a92221be4304',
    screen:'07c8fe3796b8406c271d678bcc6868608600ce9d5906814d602d8382754a69cf',
    import:'40d4acbf257ac4146dc70114d7682ad647e9c2b504a599874852994d40fa35db',
    desk:'8368e0d2e8da5d4c1e98cd9f64fba442f044771708e7728d2c4416d097dcb8a5'},
} as const;
export async function checkScreens(latest:BatchSet,override:Record<string,Buffer>={}){
  const totals:Record<string,number>={};
  const rows=(await loadReference()).rows;
  for(const [label,pins] of Object.entries(screens)){
    async function snapshot(kind:'screen'|'import'|'desk'){
      const name=kind+'-'+label;
      const bytes=override[name]??await readFile(new URL('../eval/archive/attempt-consistency/'+name+'.json',import.meta.url));
      assert.equal(hash('sha256',bytes),pins[kind]);
      return JSON.parse(bytes.toString());
    }
    checkBrowser(await snapshot('screen'),pins.application);
    checkRoundTrip(await snapshot('import'),rows,pins.application);
    const earlier=await snapshot('desk');
    assert.equal(earlier.source.application,pins.application);
    assert.notEqual(latest.source.application,pins.application);
    assert.deepEqual(earlier.totals,latest.totals);
    assert.deepEqual(earlier.groups,latest.groups);
    totals[label]=latest.groups.reduce((sum,g)=>sum+g.batches.length,0);
    assert.equal(totals[label],798);
  }
  const file='coverage-trial';
  const old=override[file]??await readFile(new URL('../eval/archive/attempt-consistency/'+file+'.json',import.meta.url));
  assert.equal(hash('sha256',old),'8c2cfa37c358b800c1da6dd1feaed1651d3beefc6c6ce9e60cd377dc75c95b7e');
  const prior=JSON.parse(old.toString());
  const current=JSON.parse(await readFile(new URL('../eval/results/visitor-coverage.json',import.meta.url),'utf8'));
  assert.equal(prior.source.application,screens.trial.application);
  assert.equal(prior.source.sources['eval/results/workbench-study.json'],screens.trial.desk);
  assert.equal(current.source.application,latest.source.application);
  assert.deepEqual(prior.groups,current.groups);
  return totals;
}
if(import.meta.main){
  assert.deepEqual(process.argv.slice(2),['--check']);
  const results=new URL('../eval/',import.meta.url);
  const previous=await readFile(new URL('archive/attempt-consistency/desk-before.json',results));
  const latest=JSON.parse(await readFile(new URL('results/workbench-study.json',results),'utf8'));
  console.log({...await archived(),identicalBatches:compareBatches(previous,latest),archivedScreens:await checkScreens(latest)});
}
