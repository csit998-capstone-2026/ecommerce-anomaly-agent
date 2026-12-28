import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {brute,generate} from './onset-study.ts';
import {onsetSensitivity as prefix} from './onset-index.js';
import {onsetSensitivity as sweep} from '../web/business-view.js';

const seed=998628;
const methods=['variable','flat','spike'] as const;
const root=new URL('../',import.meta.url);
const digest=(v:unknown)=>hash('sha256',JSON.stringify(v));
type Input=ReturnType<typeof generate> extends Generator<infer Row>?Omit<Row,'mode'>&{mode:string}:never;
export function* sampleSweeps(profiles=24):Generator<Input>{
  let state=seed;
  function integer(n:number){
    state^=state<<13;state^=state>>>17;state^=state<<5;
    return Math.floor((state>>>0)*n/4294967296);
  }
  const date=(i:number)=>new Date(Date.UTC(2023,10,5+i)).toISOString().slice(0,10);
  for(let profile=0;profile<profiles;profile++){
    const raw=Array.from({length:365+63},()=>integer(240));
    for(const prior of [14,35,91,182,365])for(const length of [1,8,28,63]){
      const history=integer(prior),changed=prior+integer(length);
      const baseline={start:date(0),end:date(prior-1)},anomaly={start:date(prior),end:date(prior+length-1)};
      const order=Array.from({length:prior+length},(_,i)=>i);
      for(let i=order.length-1;i>0;i--){
        const j=integer(i+1);
        [order[i],order[j]]=[order[j]!,order[i]!];
      }
      for(const mode of methods){
        const series=order.map(i=>({date:date(i),metricStates:{units_sold:'ok'},
          units_sold:mode==='variable'?raw[i]!:mode==='flat'?[0,85,100,115][(i+profile)%4]!:i===history?160:i===changed?85:100}));
        yield {profile,prior,length,mode,baseline,anomaly,series};
      }
    }
  }
}
export function* sweepPairs(records:Iterable<Input>){
  for(const input of records){
    const {prior,length,mode,profile,baseline:b,anomaly:a,series:s}=input;
    const r=sweep(b,a,s),v=prefix(b,a,s),oracle=brute(b,a,s);
    assert.ok(r&&v);
    for(const item of [r,v]){
      assert.equal(item.original,oracle.original);
      assert.deepEqual(item.changes,oracle.changes);
    }
    assert.equal(r.checked,prior);
    const cap=Math.min(oracle.comparisons,prior+8*length);
    assert.ok(r.comparisons<=cap);
    yield {prior,length,profile,mode,input:digest(input),reference:digest(oracle),naive:oracle.comparisons,
      indexed:v.comparisons,ordered:r.comparisons,stableFirst:r.decidedByFirst,changes:r.changes.length,
      boundChecked:r.original===a.start,cap};
  }
}
type Check=ReturnType<typeof sweepPairs> extends Generator<infer Row>?Row:never;
export function summaryOf(rows:Check[]){
  const total=(field:'prior'|'naive'|'indexed'|'ordered'|'changes')=>rows.reduce((v,r)=>v+r[field],0);
  return {n:rows.length,exclusions:total('prior'),capped:rows.filter(r=>r.ordered<=r.cap).length,changes:total('changes'),
    stableFirst:rows.filter(r=>r.stableFirst).length,firstChecks:rows.filter(r=>r.boundChecked).length,
    naive:total('naive'),indexed:total('indexed'),ordered:total('ordered'),
    fewerThanIndex:rows.filter(r=>r.ordered<r.indexed).length,
    moreThanIndex:rows.filter(r=>r.ordered>r.indexed).length,
    sameAsScan:rows.filter(r=>r.ordered===r.naive).length};
}
function grade(input:Iterable<Input>){
  const rows=[...sweepPairs(input)];
  const modes=[...new Set(rows.map(r=>r.mode))];
  return {summary:summaryOf(rows),digest:digest(rows),
    modes:Object.fromEntries(modes.map(m=>[m,summaryOf(rows.filter(row=>row.mode===m))]))};
}

type Pair={before:number;after:number;orderedFirst:boolean};
export function trialStats(runs:Pair[]){
  assert.equal(runs.length,12);
  const ratios=runs.map(({after,before,orderedFirst},i)=>{
    assert.equal(orderedFirst,i%2===1);
    assert.ok(Number.isFinite(before)&&Number.isFinite(after)&&before>0&&after>0);
    return after/before;
  }).sort((a,b)=>a-b);
  return {faster:ratios.filter(v=>v<1).length,pairedMedian:(ratios[5]!+ratios[6]!)/2,min:ratios[0],max:ratios.at(-1)};
}
function measure(input:Input[]){
  const groups=Object.groupBy(input,x=>x.mode);
  const run=(cases:Input[],method:typeof prefix|typeof sweep)=>{
    const start=performance.now();
    let changes=0;
    for(const {baseline,anomaly,series} of cases)changes+=method(baseline,anomaly,series)!.changes.length;
    return {changes,ms:performance.now()-start};
  };
  const benchmarks:Record<string,unknown>={};
  for(const [label,cases] of Object.entries({...groups,all:input})){
    if(!cases)throw Error('Empty timing batch');
    const pairs:Pair[]=[];
    for(let i=0;i<14;i++){
      const orderedFirst=i%2===1;
      const a=run(cases,orderedFirst?sweep:prefix);
      const b=run(cases,orderedFirst?prefix:sweep);
      assert.equal(a.changes,b.changes);
      if(i>=2)pairs.push({orderedFirst,before:orderedFirst?b.ms:a.ms,after:orderedFirst?a.ms:b.ms});
    }
    benchmarks[label]={inputs:cases.length,pairs,summary:trialStats(pairs)};
  }
  return benchmarks;
}

async function stamp(){
  const files=['scripts/onset-sweep-study.ts','scripts/onset-study.ts','scripts/onset-index.js','web/business-view.js',
    'test/onset-sweep.test.ts','specs/002-operator-reliability/onset-sweep.md','eval/results/onset-study.json'];
  return Object.fromEntries(await Promise.all(files.map(async name=>[name,hash('sha256',await readFile(new URL(name,root)))])));
}
const output=new URL('eval/results/onset-sweep.json',root);
const timingFile=new URL('eval/results/onset-sweep-time.json',root);
if(import.meta.main){
  const mode=process.argv[2];
  assert.ok(['--record','--check','--time'].includes(mode));
  const source=await stamp(),rows=[...sampleSweeps()];
  assert.equal(rows.length,1440);
  const recorded=()=>readFile(output,'utf8').then(JSON.parse);
  const inputDigest=digest(rows);
  if(mode==='--time'){
    const data=await recorded();
    assert.equal(data.inputDigest,inputDigest);
    assert.deepEqual(data.source,source);
    const results=measure(rows);
    assert.deepEqual(await stamp(),source);
    await writeFile(timingFile,JSON.stringify({node:process.version,unit:'ms per local batch',data:digest(data),results},null,2)+'\n',{flag:'wx'});
  }else{
    const data={schema:'onset-sweep-1',seed,source,inputDigest,earlier:grade(generate()),fresh:grade(rows)};
    assert.equal(data.earlier.summary.n,3456);
    assert.deepEqual(await stamp(),source);
    if(mode==='--record')await writeFile(output,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
    else {
      assert.deepEqual(data,await recorded());
      const timing=JSON.parse(await readFile(timingFile,'utf8'));
      assert.equal(timing.data,digest(data));
      assert.deepEqual(Object.keys(timing.results),[...methods,'all']);
      for(const [key,r] of Object.entries(timing.results) as [string,any][]){
        assert.equal(r.inputs,key==='all'?1440:480);
        assert.deepEqual(trialStats(r.pairs),r.summary);
      }
    }
    console.log(mode,digest(data),data.earlier.summary,data.fresh.summary);
  }
}
