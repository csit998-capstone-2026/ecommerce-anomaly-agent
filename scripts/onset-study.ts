import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {challenge,verifyCorpus} from './operator-corpus.ts';
import {dailyProjection} from '../src/runtime/measurements.ts';
import {onsetSensitivity} from '../web/business-view.js';
import type {DateWindow} from '../src/domain/contracts.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';

const seed=998427;
export const scored=['traffic','conversion','shortage','promoEnd','earlyPrice','latePrice',
  'trafficStock','trafficConversion','conversionStock'];
const modes=['quiet','sustained','single','spike','edge','zero'] as const;
type Mode=typeof modes[number];
type Day={date:string;units_sold:number};
const week=(r:Day)=>new Date(r.date+'T00:00:00Z').getUTCDay();
const sum=(rs:Day[])=>rs.reduce((s,d)=>s+BigInt(d.units_sold),0n);
const checksum=(value:unknown)=>hash('sha256',JSON.stringify(value));

/** Independent scanning oracle. Rebuild both sets of sums after every one-day removal. */
export function brute(baseline:DateWindow,anomaly:DateWindow,series:Day[]){
  const ordered=series.toSorted((a,b)=>a.date.localeCompare(b.date));
  const historical=ordered.filter(d=>d.date>=baseline.start&&d.date<=baseline.end);
  const current=ordered.filter(d=>d.date>=anomaly.start&&d.date<=anomaly.end);
  let comparisons=0;
  function find(rows:Day[]){
    const groups=Map.groupBy(rows,week);
    const total=sum(rows),n=BigInt(rows.length);
    for(const row of current){
      const same=groups.get(week(row))!;
      const sold=20n*BigInt(row.units_sold);
      comparisons++;
      if(sold*n<17n*total&&sold*BigInt(same.length)<17n*sum(same))return row;
    }
  }
  function bound(rows:Day[],target:Day){
    const cutoff=(days:Day[])=>{
      const n=BigInt(days.length)*20n;
      return Number((17n*sum(days)+n-1n)/n)-1;
    };
    return Math.min(cutoff(rows),cutoff(rows.filter(x=>week(x)===week(target))));
  }
  const first=find(historical);
  const changes=[];
  for(const removed of historical){
    const rest=historical.filter(d=>d!==removed),hit=find(rest);
    if(first===hit)continue;
    const tested=current.find(d=>d===hit||d===first)!;
    changes.push({excluded:removed.date,count:removed.units_sold,after:hit?.date??null,
      tested:tested.date,sold:tested.units_sold,beforeLimit:bound(historical,tested),afterLimit:bound(rest,tested)});
  }
  return {original:first?.date??null,changes,comparisons};
}

export function compareOne(baseline:DateWindow,anomaly:DateWindow,series:Record<string,unknown>[]){
  const r=onsetSensitivity(baseline,anomaly,series);
  if(!r)return null;
  const ref=brute(baseline,anomaly,series as Day[]);
  assert.equal(r.original,ref.original);
  assert.deepEqual(r.changes,ref.changes);
  const shortcut=r.changes.filter(row=>ref.original&&new Date(ref.original).getUTCDay()===new Date(row.excluded).getUTCDay()).length;
  return {original:ref.original,compatible:r.compatible,baselineDays:r.checked,flips:ref.changes.length,shortcut,
    slow:ref.comparisons,fast:r.comparisons,building:r.building,digest:checksum(r)};
}
type Result=NonNullable<ReturnType<typeof compareOne>>;
export function stats(rows:Result[]){
  const total=(key:'slow'|'fast'|'building'|'flips'|'baselineDays'|'shortcut')=>rows.reduce((n,row)=>n+row[key],0);
  return {cases:rows.length,baselineDays:total('baselineDays'),unstable:rows.filter(r=>r.flips>0).length,
    mismatches:0,legacyDifferences:rows.filter(r=>!r.compatible).length,changes:total('flips'),
    sameWeekdayFound:total('shortcut'),sameWeekdayMissedInputs:rows.filter(r=>!r.shortcut&&r.flips).length,
    slow:total('slow'),fast:total('fast'),building:total('building'),fewer:rows.filter(r=>r.fast<r.slow).length,
    equal:rows.filter(r=>r.fast===r.slow).length,more:rows.filter(r=>r.fast>r.slow).length};
}

export function* generate(profiles=72){
  let state=seed;
  function random(){
    state^=state<<13;state^=state>>>17;state^=state<<5;
    return (state>>>0)/4294967296;
  }
  const date=(i:number)=>new Date(Date.UTC(2024,0,1+i)).toISOString().slice(0,10);
  for(let profile=0;profile<profiles;profile++){
    const levels=Array.from({length:7},()=>100+Math.floor(400*random()));
    for(const prior of [14,35,91,182])for(const length of [14,42]){
      const calendar=Array.from({length:prior+length},(_,i)=>Math.round(levels[i%7]!*(.91+.18*random())));
      const baseline={start:date(0),end:date(prior-1)},anomaly={start:date(prior),end:date(calendar.length-1)};
      const mid=prior+length/2;
      const mean=(a:number[])=>a.reduce((s,x)=>s+x,0)/a.length;
      const reference=calendar.slice(0,prior);
      const edge=.85*Math.min(mean(reference),mean(reference.filter((_,i)=>i%7===mid%7)));
      for(const mode of modes){
        const values=calendar.map((n,i)=>{
          if(mode==='spike'&&i===2)return 3*n;
          if(mode==='single'&&i===prior+profile%7)return Math.round(n*.5);
          if(mode==='sustained'&&i>=mid)return Math.round(n*.6);
          if(mode==='edge'&&i===mid)return Math.floor(edge)+profile%3-1;
          if(mode==='zero'&&i>=prior)return 0;
          return n;
        });
        const series=values.map((n,i)=>({date:date(i),units_sold:n,metricStates:{units_sold:'ok'}}));
        yield {profile,prior,length,mode,baseline,anomaly,series};
      }
    }
  }
}

export function knownExample(){
  for(const pair of challenge('confirmation'))if(pair.label.profile===3&&pair.label.scenario==='traffic')return pair.input;
  throw Error('Expected regression input is missing');
}

const root=new URL('../',import.meta.url);
async function stamp(){
  const paths=['web/business-view.js','scripts/operator-corpus.ts','scripts/onset-study.ts','examples/onset-review.json',
    'eval/results/operator-corpus.json','specs/002-operator-reliability/onset-sensitivity.md','package-lock.json'];
  const entries=await Promise.all(paths.map(async p=>[p,hash('sha256',await readFile(new URL(p,root)))]));
  return {source:(await sourceSnapshot()).sourceSha256,files:Object.fromEntries(entries)};
}
export async function compareOnsets(){
  const source=await stamp();
  await verifyCorpus();
  assert.deepEqual(knownExample(),JSON.parse(await readFile(new URL('examples/onset-review.json',root),'utf8')));
  const actual=[];
  for(const {input,label} of challenge('confirmation')){
    const {baselineWindow,anomalyWindow}=input.diagnosisCase;
    const {series}=dailyProjection(input.observations);
    const check=compareOne(baselineWindow,anomalyWindow,series);
    const score=scored.includes(label.scenario);
    if(score)assert.ok(check);
    actual.push({profile:label.profile,scenario:label.scenario,check,reference:score?label.onset:null});
  }
  const positives=actual.filter(row=>row.reference);
  assert.equal(positives.length,432);
  const off=positives.filter(r=>r.check!.original!==r.reference);
  const alerts=off.filter(r=>r.check!.compatible&&r.check!.flips);
  const correct=positives.filter(r=>r.check!.original===r.reference);
  const known={n:actual.length,unavailable:actual.filter(r=>!r.check).length,eligible:positives.length,
    matched:correct.length,unmatched:off.length,alerted:alerts.length,
    alertedProfiles:new Set(alerts.map(x=>x.profile)).size,notAlerted:off.length-alerts.length,
    flaggedWhenMatched:correct.filter(r=>r.check!.compatible&&r.check!.flips).length,
    others:actual.filter(r=>!r.reference&&r.check).length,otherUnstable:actual.filter(r=>!r.reference&&r.check?.flips).length,
    digest:checksum(actual)};
  const stress:{profile:number;prior:number;length:number;mode:Mode;check:Result}[]=[];
  const inputs=[];
  for(const row of generate()){
    const {baseline,anomaly,series,profile,prior,length,mode}=row;
    const check=compareOne(baseline,anomaly,series);
    assert.ok(check);
    inputs.push(checksum(row));
    stress.push({profile,prior,length,mode,check});
  }
  assert.equal(stress.length,3456);
  const aggregate=(rows:typeof stress)=>stats(rows.map(r=>r.check));
  const main=aggregate(stress.filter(r=>r.prior>=91&&r.length===42&&['sustained','edge'].includes(r.mode)));
  assert.equal(main.cases,288);
  const byMode=Object.fromEntries(modes.map(mode=>[mode,aggregate(stress.filter(r=>r.mode===mode))]));
  const groups=Array.from(Map.groupBy(stress,r=>r.profile),([profile,rows])=>
    ({profile,summary:aggregate(rows),digest:checksum(rows)}));
  assert.deepEqual(await stamp(),source);
  return {protocol:'onset-influence-v1',source,seed,
    scope:'Controlled and known inputs. Counts compare threshold predicates only. Dates are not validated causal labels.',
    known,stress:{inputs:checksum(inputs),summary:aggregate(stress),main,byMode,groups},passed:main.fast<main.slow};
}
if(import.meta.main){
  const [flag,...extra]=process.argv.slice(2);
  assert.ok(['--check','--record'].includes(flag!)&&!extra.length);
  const path=new URL('eval/results/onset-study.json',root);
  const report=await compareOnsets();
  const text=JSON.stringify(report)+'\n';
  if(flag==='--record')await writeFile(path,text,{flag:'wx'});
  else assert.ok(text===await readFile(path,'utf8'),'Onset study did not reproduce');
  console.log(flag,report.passed,checksum(report));
}
