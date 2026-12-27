import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {dailyProjection} from '../src/runtime/measurements.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {visitorSheet} from '../web/review-sheet.js';
import {saveOnce} from './market-study.ts';
import {design,simulate,labels,levels,patterns,identity,confirmDesign,type Product} from './traffic/simulator.ts';
import {estimate,knownWeights,pick,statistics,interval,adoption,type Evidence} from './traffic/score.ts';

const root=new URL('../',import.meta.url);
const path=(name:string)=>new URL('eval/results/visitor-'+name+'.json',root);
const sha=(data:string|Buffer)=>hash('sha256',data);
const key=(obj:unknown)=>sha(JSON.stringify(obj));
const metrics=['visitors','units_sold','stock_on_hand'];
const files=['specs/002-operator-reliability/traffic-recovery.md','package-lock.json',
  'web/review-sheet.js','web/intake.js','web/daily-csv.js','web/business-view.js',
  'scripts/visitor-study.ts','scripts/traffic/simulator.ts','scripts/traffic/score.ts',
  'test/visitor-worksheet.test.ts','test/visitor-scenario.test.ts','test/visitor-score.test.ts','test/visitor-study.test.ts'];
export async function registration(){
  const tracked=await Promise.all(files.map(async f=>[f,sha(await readFile(new URL(f,root)))]));
  const partition=(part:Product['partition'])=>design(part).map(p=>[identity(p),p.cell]);
  return {format:'visitor-1',sources:Object.fromEntries(tracked),runtime:(await sourceSnapshot()).sourceSha256,
    rowsPerProduct:labels.length,weights:knownWeights,
    partitions:{development:partition('development'),confirmation:partition('confirmation')}};
}

export function record(product:Product,examples:ReturnType<typeof simulate>){
  assert.deepEqual(examples.map(e=>e.kind),labels);
  const observations=examples.map(({kind,data,target,expected,realized})=>{
    const input=versionOf(acceptBusinessInput(data));
    const {series}=dailyProjection(data.observations);
    const report=visitorSheet({run:{...data.diagnosisCase,queriedMetrics:metrics},series});
    const reference=key([input,kind,expected,realized,target]);
    let facts:Evidence|null=null;
    if(report.status==='ready'){
      assert.deepEqual(report.days.map((d:{delta:number})=>d.delta),target);
      const scale=report.beforeUnits*report.afterDays/report.beforeDays;
      facts={scale,expected,realized,estimate:estimate(report)};
    }else assert.ok(['denominator','no_gap','not_down'].includes(report.status));
    return {kind,input,reference,expected,realized,state:report.status,facts};
  });
  const [first,,,,,lowQuality]=observations;
  assert.equal(first!.input,lowQuality!.input);
  assert.equal(first!.expected/2,lowQuality!.expected);
  assert.deepEqual(first!.facts?.estimate,lowQuality!.facts?.estimate);
  return {product,id:identity(product),observations};
}

type Row=ReturnType<typeof record>;
const extract=(rows:Row[],kind?:typeof labels[number])=>rows.map(group=>group.observations.flatMap(
  item=>item.facts&&(!kind||item.kind===kind)?[item.facts]:[]));
export function checkRecord(rows:Row[],split:Product['partition']){
  confirmDesign(rows.map(r=>r.product),split);
  for(const row of rows)assert.deepEqual(row,record(row.product,simulate(row.product)));
}

export function choose(rows:Row[]){
  assert.ok(rows.every(r=>r.product.partition!=='confirmation'),'Do not select weights on confirmation results');
  return pick(extract(rows));
}
function lookup<K extends string,T>(keys:readonly K[],select:(k:K)=>T){
  return Object.fromEntries(keys.map(k=>[k,select(k)])) as Record<K,T>;
}
export function table(rows:Row[],index:number){
  const excluded:Record<string,number>={};
  for(const group of rows)for(const o of group.observations)if(!o.facts)excluded[o.state]=(excluded[o.state]??0)+1;
  const report=(group:Row[])=>statistics(extract(group),index);
  const all=report(rows);
  const byLevel=lookup(levels,v=>report(rows.filter(r=>r.product.level===v)));
  const byPattern=lookup(patterns,v=>report(rows.filter(r=>r.product.pattern===v)));
  const byKind=lookup(labels,v=>statistics(extract(rows,v),index));
  assert.equal(all.eligible+Object.values(excluded).reduce((a,b)=>a+b,0),labels.length*rows.length);
  return {all,excluded,byLevel,byPattern,byKind};
}
function rollup(split:'development'|'confirmation',plan:string,rows:Row[],index:number){
  confirmDesign(rows.map(r=>r.product),split);
  const digest=rows.map(row=>row.observations.map(o=>[o.input,o.reference]));
  return {split,plan,inputs:key(digest.flat().map(x=>x[0])),reference:key(digest.flat().map(x=>x[1])),
    summary:table(rows,index),rows};
}
const generate=(part:'development'|'confirmation')=>design(part).map(p=>record(p,simulate(p)));

function developmentBlock(plan:string){
  const rows=generate('development'),selection=choose(rows);
  return {...rollup('development',plan,rows,selection.index),selection};
}
function holdoutBlock(plan:string,dev:ReturnType<typeof developmentBlock>){
  const index=dev.selection.index,rows=generate('confirmation');
  const entry=rollup('confirmation',plan,rows,index);
  const compare=(method:'base'|'fixed')=>{
    const groups=Array.from({length:24},()=>[] as number[]);
    for(const row of rows){
      const result=statistics(extract([row]),index).methods;
      if(result)groups[row.product.cell]!.push(result.adaptive.normalized-result[method].normalized);
    }
    return groups.every(g=>g.length>0)?interval(groups):null;
  };
  const deltas={base:compare('base'),fixed:compare('fixed')};
  const diff=(part:ReturnType<typeof statistics>,method:'base'|'fixed')=>
    part.methods!.adaptive.normalized-part.methods![method].normalized;
  const {byLevel,byPattern}=entry.summary;
  const effects=deltas.base&&deltas.fixed?{
    devBase:diff(dev.summary.all,'base'),devFixed:diff(dev.summary.all,'fixed'),
    upperBase:deltas.base.high,upperFixed:deltas.fixed.high,light:diff(byLevel.light,'base'),flat:diff(byPattern.flat,'base')
  }:null;
  const gate=effects?adoption(effects):{use:false,failed:['missing-stratum']};
  return {...entry,chosenWeight:dev.selection.weight,development:key(dev),deltas,effects,gate};
}

async function matched(name:string,expected:unknown){
  const bytes=await readFile(path(name));
  assert.equal(sha(bytes),sha(JSON.stringify(expected)+'\n'),name+' changed');
}
if(import.meta.main){
  const action=process.argv[2];
  assert.equal(process.argv.length,3);
  assert.ok(['--register','--development','--confirmation','--check'].includes(action!));
  const plan=await registration();
  const signature=key(plan);
  if(action==='--register'){
    await saveOnce(path('plan'),plan);
    console.log('registered',signature);
  }else{
    await matched('plan',plan);
    const dev=developmentBlock(signature);
    if(action==='--development'){
      assert.deepEqual(await registration(),plan);
      await saveOnce(path('development'),dev);
      console.log('development',key(dev),dev.selection);
    }else{
      await matched('development',dev);
      const result=holdoutBlock(signature,dev);
      assert.deepEqual(await registration(),plan);
      if(action==='--confirmation')await saveOnce(path('confirmation'),result);
      else await matched('confirmation',result);
      console.log(action,key(result),result.summary.all.eligible,'eligible',result.gate);
    }
  }
}
