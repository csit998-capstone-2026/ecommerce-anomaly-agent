import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFile,writeFile } from 'node:fs/promises';
import { loadAggregates,dataset } from '../eval/uci-replay.ts';
import type { BusinessDataset } from '../src/data/json-tools.ts';
import { salesSensitivity,itemBoundary,type SalesSensitivity,evaluateSales } from '../src/algorithms/sales-screen.ts';
import { challenge,verifyCorpus } from './operator-corpus.ts';
import { confirmationData } from './confirmation.ts';

export function testThresholds(){
  const result={periodPairs:35*35,baseTotals:120,threshold:'1/10',comparisons:0,onBoundary:0,previousMismatches:0,currentMismatches:0};
  for(let b=1;b<=35;b++)for(let a=1;a<=35;a++)for(let B=1;B<=120;B++){
    const edge=Math.floor((9*B*a)/(10*b));
    const current=Number(itemBoundary(BigInt(B),b,a,.1));
    for(let A=Math.max(0,edge-1);A<=edge+1;A++){
      const truth=10*A*b<=9*B*a;
      const old=((B/b)-(A/a))/(B/b)>=.1;
      result.comparisons++;
      if(10*A*b===9*B*a)result.onBoundary++;
      if(truth!==old)result.previousMismatches++;
      if(truth!==(A<=current))result.currentMismatches++;
    }
  }
  assert.equal(result.currentMismatches,0);
  return result;
}

/** Independent finite-data implementation. A fresh filtering pass for every removed day.
 * Association between an omitted day and a changed screen is descriptive only. */
export function referenceInfluence(input:BusinessDataset):SalesSensitivity|null{
  const {baselineWindow:baseline,anomalyWindow:anomaly}=input.diagnosisCase;
  const required=(w:typeof baseline)=>Math.ceil((1+(Date.parse(w.end)-Date.parse(w.start))/86400000)/2);
  const dates=new Map<string,number>();
  for(const row of input.observations){
    if(row.metric!=='units_sold'||row.status!=='ok'||row.value===null||!row.sourceUpdatedAt||
       Date.parse(row.sourceUpdatedAt)<Date.parse(row.observedDate))continue;
    const old=dates.get(row.observedDate);
    if(old!==undefined&&old!==row.value)return null;
    dates.set(row.observedDate,row.value);
  }
  const days=[...dates];
  function trial(skip?:string){
    const sum=(w:typeof baseline)=>{
      const active=days.filter(([d])=>d!==skip&&d>=w.start&&d<=w.end);
      return {n:active.length,total:active.reduce((acc,x)=>acc+x[1],0)};
    };
    const b=sum(baseline),a=sum(anomaly);
    if(!b.total||b.n<required(baseline)||a.n<required(anomaly))return null;
    const x=a.total*b.n,y=b.total*a.n;
    assert.ok([10*x,9*y].every(Number.isSafeInteger));
    const limit=Math.floor(9*y/(10*b.n));
    const triggered=10*x<=9*y;
    return {triggered,changeRatio:(x-y)/y,changeNeeded:limit-a.total+Number(triggered)};
  }
  const base=trial();
  if(!base)return null;
  const tests=days.flatMap(([date])=>{
    const result=trial(date);
    if(!result)return [];
    const window:('baseline'|'anomaly')=date<=baseline.end?'baseline':'anomaly';
    return [{date,window,...result}];
  });
  const flip=tests.filter(r=>r.triggered!==base.triggered).sort((x,y)=>
    Math.abs(y.changeRatio-base.changeRatio)-Math.abs(x.changeRatio-base.changeRatio)||x.date.localeCompare(y.date));
  const checked=tests.length,unavailable=dates.size-checked;
  return {threshold:.1,triggered:base.triggered,checked,unavailable,changeNeeded:base.changeNeeded,
    level:flip.length?'sensitive':unavailable?'limited':'stable',flipCount:flip.length,
    examples:flip.slice(0,3).map(({date,window,changeRatio})=>({date,window,changeRatio})),
    minRatio:checked?Math.min(...tests.map(x=>x.changeRatio)):null,
    maxRatio:checked?Math.max(...tests.map(x=>x.changeRatio)):null};
}
export function auditInfluence(actual:SalesSensitivity|null,expected:SalesSensitivity|null){
  assert.deepEqual(actual,expected);
}

function recheck(input:BusinessDataset,expected:SalesSensitivity|null){
  const {diagnosisCase:scope,observations}=input;
  const base=evaluateSales(scope,observations);
  assert.equal(base.triggered,expected?.triggered??null);
  if(!expected)return;
  const days=new Set(observations.filter(r=>r.metric==='units_sold'&&r.status==='ok'&&r.sourceUpdatedAt&&
    Date.parse(r.sourceUpdatedAt)>=Date.parse(r.observedDate)).map(r=>r.observedDate));
  let flips=0,checked=0;
  for(const date of days){
    const reduced=observations.filter(row=>row.observedDate!==date);
    const {triggered}=evaluateSales(scope,reduced);
    if(triggered===null)continue;
    checked++;
    if(triggered!==base.triggered)flips++;
  }
  assert.equal(checked,expected.checked);
  assert.equal(flips,expected.flipCount);
}
const file=new URL('../eval/results/sensitivity-study.json',import.meta.url);
async function signature(){
  const files=['scripts/sensitivity-study.ts','src/algorithms/sales-screen.ts','src/algorithms/daily-observations.ts',
    'eval/uci-replay.ts','scripts/confirmation.ts','scripts/operator-corpus.ts','data/uci-replay/daily.csv',
    'data/uci-replay/manifest.json','specs/002-operator-reliability/sensitivity.md'];
  return Object.fromEntries(await Promise.all(files.map(async f=>[f,hash('sha256',await readFile(new URL('../'+f,import.meta.url)))])));
}
function review(id:string,input:BusinessDataset){
  const {diagnosisCase:scope,observations}=input;
  const result=salesSensitivity(scope,observations);
  auditInfluence(result,referenceInfluence(input));
  auditInfluence(salesSensitivity(scope,observations.toReversed()),result);
  recheck(input,result);
  if(!result)return {id,level:'unavailable',triggered:null,checked:0,unavailable:0,flipCount:0};
  const {level,triggered,checked,unavailable,flipCount,changeNeeded}=result;
  return {id,level,triggered,checked,unavailable,flipCount,changeNeeded,first:result.examples[0]?.date??null};
}
function totals(rows:ReturnType<typeof review>[]){
  return {cases:rows.length,eligible:rows.filter(r=>r.triggered!==null).length,triggered:rows.filter(r=>r.triggered===true).length,
    sensitive:rows.filter(r=>r.flipCount>0).length,sensitiveTriggered:rows.filter(r=>r.flipCount>0&&r.triggered).length,
    limited:rows.filter(r=>r.level==='limited').length,stable:rows.filter(r=>r.level==='stable').length,
    checked:rows.reduce((s,r)=>s+r.checked,0),unavailable:rows.reduce((s,r)=>s+r.unavailable,0),
    flips:rows.reduce((s,r)=>s+r.flipCount,0),rowsSha256:hash('sha256',JSON.stringify(rows))};
}
export async function sensitivityStudy(){
  const source=await signature();
  await verifyCorpus();
  const {daily,manifest}=await loadAggregates();
  const real=[...daily].map(([id,series])=>review(id,dataset(id,series,manifest)));
  const known=confirmationData().inputs.map(r=>review(r.diagnosisCase.caseId,r));
  const synthetic=[];
  for(const {input} of challenge('confirmation'))synthetic.push(review(input.diagnosisCase.caseId,input));
  const thresholds=testThresholds();
  assert.deepEqual(source,await signature());
  return {version:'screen-influence-1',scope:'Delete one observed day at a time. Checks the volume threshold only. Reused cases.',
    source,thresholds,public:{source:manifest.source.doi,license:manifest.source.license,summary:totals(real),rows:real},
    regression:totals(known),operator:totals(synthetic)};
}
if(import.meta.main){
  const opt=process.argv[2];
  if(!['--record','--check'].includes(opt!))throw Error('Expected --record or --check');
  const result=await sensitivityStudy();
  if(opt==='--record')await writeFile(file,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  else assert.deepEqual(result,JSON.parse(await readFile(file,'utf8')));
  console.log(JSON.stringify({thresholds:result.thresholds,public:result.public.summary,
    regression:result.regression,operator:result.operator}));
}
