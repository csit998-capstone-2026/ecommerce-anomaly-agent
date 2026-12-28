/** Separate, prospectively specified synthetic check, no reuse of generator or labels. */
import {hash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {METRIC_UNITS,type Cause,type Metric,type Observation,type Verification} from '../src/domain/contracts.ts';
import {createJsonReadOnlyTools,type BusinessDataset} from '../src/data/json-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {sourceSnapshot} from './source-snapshot.ts';

const scenarios:Record<string,Cause|null>={
  hiddenAvailability:null, outage:'stockout', traffic:'traffic_decline', checkout:'conversion_decline',
  checkoutThenSupply:'conversion_decline', supplyThenTraffic:'stockout',
  stable:null, offerThenSupply:'price_or_promotion_change', sparseLedger:null,
  trafficThenSupply:'traffic_decline', hiddenCheckout:null, zeroVisitors:'traffic_decline',
};
const iso = (day:number)=>new Date(day).toISOString().slice(0,10);
const dayMs=86400000;
const digest=(v:unknown)=>hash('sha256',JSON.stringify(v));
function makeInput(block:number,scene:string):BusinessDataset {
  const caseId = 'q'+digest([block,scene,4903]).slice(0,12);
  const scope = {caseId,schemaVersion:1 as const,storeId:'local',skuId:'sample'};
  const n = [7,10,14,21][block%4];
  const start = Date.UTC(2024,0,1)+(block*19+4)*dayMs;
  const date = (i:number)=>iso(start+i*dayMs);
  const low = [0.58,0.78,0.91][Math.floor(block/4)%3];
  const baselineStart = date(-21);
  const diagnosisCase={...scope,baselineWindow:{start:baselineStart,end:date(-1)},
    anomalyWindow:{start:date(0),end:date(n-1)}};
  const onset = block%3===0?0:1;
  const second = Math.max(onset+3, Math.floor(n*0.54));
  const observations:Observation[]=[];
  for(let i=-21;i<n;i++){
    const weekday = (i%7+7)%7;
    const pattern = [low, 1.05, 1.14, 1.22, 0.91, 1, 1.09][weekday];
    const wobble=1+0.018*Math.sin(i+block*5);
    const shifted=i>=onset;
    const supply = shifted && (scene==='hiddenAvailability'||scene==='outage' ||
      scene==='supplyThenTraffic' && i<second ||
      (i>=second && ['trafficThenSupply','offerThenSupply','checkoutThenSupply'].includes(scene)));
    const stop = shifted && scene==='zeroVisitors';
    const trafficHit=shifted && (['traffic','trafficThenSupply'].includes(scene)||scene==='supplyThenTraffic' && i>=second);
    const traffic = stop?0:Math.round((800+block*51)*pattern*wobble*(trafficHit?0.42:1));
    const priceRise = scene==='offerThenSupply' && shifted;
    const rate = shifted && (['checkout','checkoutThenSupply','hiddenCheckout','sparseLedger'].includes(scene)||priceRise)?0.038:0.09;
    const orders = supply ? 0 : Math.round(traffic*rate);
    const observed:Record<Metric,number>={visitors:traffic,paid_orders:orders,
      units_sold:Math.round(orders*(1.34+(block%5)/10)),stock_on_hand:supply?0:500,
      price:priceRise?129:99,promotion_active:0};
    for (const metric of Object.keys(observed) as Metric[]){
      if (scene==='hiddenAvailability' && metric==='stock_on_hand') continue;
      if (scene==='hiddenCheckout' && ['stock_on_hand','paid_orders','promotion_active','price'].includes(metric)) continue;
      if (scene==='sparseLedger' && metric==='units_sold' && i>=0 && i%4!==0) continue;
      const observedDate = date(i);
      observations.push({...scope,observationId:'r'+observations.length,
        metric,value:observed[metric],unit:METRIC_UNITS[metric],observedDate,
        source:'local',sourceUpdatedAt:observedDate+'T22:20:00Z',fetchedAt:observedDate+'T23:20:00Z',status:'ok'});
    }
  }
  return {diagnosisCase,observations,synthetic:true};
}
export function makePanel(){
  return Array.from({length:24},(_,block)=>Object.entries(scenarios).map(([scene,key])=>
    ({block,scene,key,dataset:makeInput(block,scene)}))).flat();
}
export function gradeReport(key:Cause|null,status:Verification['status'],cause:Cause) {
  if(status!=='supported')return key===null?'correct':'unnecessaryDefer';
  return cause===key?'correct':'unsafe';
}
const arms={pre:{availability:false,weekday:false,phase:false},
  availability:{availability:true,weekday:false,phase:false},
  weekday:{availability:false,weekday:true,phase:false},
  phase:{availability:false,weekday:false,phase:true},
  combined:{availability:true,weekday:true,phase:true}};
type Arm=keyof typeof arms;
type Prediction={status:Verification['status'];cause:Cause;queries:Metric[]};
async function predict(dataset:BusinessDataset,arm:Arm):Promise<Prediction>{
  const result=await diagnoseWithTools(dataset.diagnosisCase,createJsonReadOnlyTools(dataset),
    {diagnosticControls:arms[arm],maxFollowUpQueries:4,maxRepairRounds:0});
  return {status:result.verification.status,cause:result.ranking[0].cause,queries:result.queriedMetrics};
}
const names = Object.keys(arms) as Arm[];
async function measure({block,scene,key,dataset}:ReturnType<typeof makePanel>[number]){
  const cases={} as Record<Arm,Prediction & {grade:string}>;
  for(const name of names) {
    const pred=await predict(dataset,name);
    cases[name]={...pred,grade:gradeReport(key,pred.status,pred.cause)};
  }
  return {id:dataset.diagnosisCase.caseId,block,scene,key,cases};
}
type Output=Awaited<ReturnType<typeof measure>>;
function summarize(rows:Output[]){
  const total=(name:Arm)=>{
    const items=rows.map(r=>r.cases[name]);
    return {cases:rows.length,correct:items.filter(v=>v.grade==='correct').length,
      unsafe:items.filter(v=>v.grade==='unsafe').length,unnecessaryDefer:items.filter(v=>v.grade==='unnecessaryDefer').length,
      queries:items.reduce((n,r)=>n+r.queries.length,0)};
  };
  return Object.fromEntries(names.map(n=>[n,total(n)])) as Record<Arm,ReturnType<typeof total>>;
}
if(import.meta.main){
  const inputs=makePanel();
  const rows:Output[]=[];
  for(const input of inputs) rows.push(await measure(input));
  const totals=summarize(rows);
  const {pre,combined}=totals;
  const positiveCases=rows.filter(r=>r.key!==null).length;
  const panelGate={fewerUnsafe:combined.unsafe<pre.unsafe, noAccuracyLoss:combined.correct>=pre.correct,
    abstentionLimit:combined.unnecessaryDefer-pre.unnecessaryDefer<=0.02*positiveCases,
    queryLimit:combined.queries-pre.queries<=rows.length*0.5};
  const path=new URL('../data/mock-v1/files/evaluation/',import.meta.url);
  const data:BusinessDataset[]=JSON.parse(await readFile(new URL('commerce.inputs.json',path),'utf8'));
  const gold=JSON.parse(await readFile(new URL('commerce.labels.json',path),'utf8'));
  const regressions=[];
  for(const d of data){
    const a=await predict(d,'pre'), b=await predict(d,'combined');
    const label=gold.find((item:{caseId:string})=>item.caseId===d.diagnosisCase.caseId);
    const unsafe=(p:Prediction)=>p.status==='supported' && (!label.decisionSupported||!label.causes.includes(p.cause));
    if(!unsafe(a)&&unsafe(b))regressions.push(label.caseId);
  }
  const result={synthetic:true,source:await sourceSnapshot(),
    inputHash:digest(inputs.map(v=>v.dataset)),keyHash:digest(inputs.map(v=>v.key)),
    panelGate,regressions,positiveCases,totals,
    byScene:Object.fromEntries(Object.keys(scenarios).map(k=>[k,summarize(rows.filter(r=>r.scene===k))])),
    byBlock:Array.from({length:24},(_,b)=>summarize(rows.filter(r=>r.block===b))),rows};
  await writeFile(new URL('results/supply-challenge.json',import.meta.url),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify({panelGate,regressions,totals},null,2));
}
