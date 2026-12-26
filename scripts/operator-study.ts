import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFile,writeFile } from 'node:fs/promises';
import { diagnoseWithTools,type AgentOptions } from '../src/agent/diagnose.ts';
import { rankCauses } from '../src/algorithms/ranking.ts';
import { verifyConclusion } from '../src/algorithms/verification.ts';
import type { BusinessDataset } from '../src/data/json-tools.ts';
import { createSnapshotReadTools } from '../src/data/snapshot-tools.ts';
import type { Cause,Metric,Verification,RankedHypothesis } from '../src/domain/contracts.ts';
import { operatorCode } from '../eval/operator-provenance.ts';
import { certification,checkEquivalence,originals,initialCode,verifyInitial,verifyEquivalence } from '../eval/operator-equivalence.ts';
import { pairedBootstrapDifferences } from '../eval/modules-4-5.ts';
import { challenge,verifyCorpus,type Costs,type Split,type Decision } from './operator-corpus.ts';
import { confirmationData,fingerprints } from './confirmation.ts';

const root=new URL('../eval/results/',import.meta.url);
const controls={availability:true,weekday:true,phase:true,accounting:true};
const sources=['stockout','traffic_decline','conversion_decline','price_or_promotion_change'];
const codes:Record<Metric,string>={units_sold:'u',visitors:'v',stock_on_hand:'s',paid_orders:'o',promotion_active:'m',price:'p'};
const metrics=Object.keys(codes) as Metric[];
const budgets=[0,1,2,3,4];
const policies=['adaptive','fixed','cheap','eligible-fixed'] as const;
const grid=budgets.flatMap(budget=>policies.map(policy=>policy+budget));
export const agentMethods=['old','timeline','adaptiveOnly',...grid];
const complete=['allOld','allTimeline'];
const methods=[...agentMethods,...complete];
interface Cell {d:Decision;l:boolean;r:string}
type Reference={primary:Decision;later:Cause|null};
interface Row extends Reference{
  profile:number;scenario:string;id:string;prices:Costs;values:Record<string,Cell>;
}
const round=(v:number)=>Number(v.toFixed(6))||0;
const digest=(v:unknown)=>hash('sha256',JSON.stringify(v));
export const encodeReadLog=(reads:Metric[])=>reads.map(m=>codes[m]).join('');

function cell(verdict:Verification,ranking:RankedHypothesis[],reads:Metric[]):Cell{
  const d=verdict.status==='supported'?ranking[0]!.cause:verdict.screening?.outcome==='normal'?'normal':'defer';
  return {d,l:verdict.laterCause==='stockout',r:encodeReadLog(reads)};
}
function settings(method:string):AgentOptions{
  if(!grid.includes(method)){
    assert.ok(['old','timeline','adaptiveOnly'].includes(method));
    return {diagnosticControls:{...controls,timeline:method==='timeline',adaptive:method==='adaptiveOnly'}};
  }
  const queryOrder=policies.find(mode=>method.slice(0,-1)===mode);
  assert.ok(queryOrder);
  return {queryOrder,maxFollowUpQueries:Number(method.at(-1))};
}
export async function agentCell(data:BusinessDataset,prices:Costs,method:string):Promise<Cell>{
  const options=settings(method);
  const tools=createSnapshotReadTools(data,digest(data));
  const out=await diagnoseWithTools(data.diagnosisCase,tools,{...options,metricCosts:prices});
  const actual=out.trace.filter(event=>event.kind==='tool_decision'&&event.decision==='execute').map(e=>e.metric!);
  assert.deepEqual(out.queriedMetrics,actual);
  assert.ok(actual.length<=2+(options.maxFollowUpQueries??4));
  return cell(out.verification,out.ranking,actual);
}
function allCell(input:BusinessDataset,timeline:boolean){
  const {diagnosisCase:d,observations:rows}=input;
  const options={diagnosticControls:{...controls,timeline,adaptive:false}};
  const {evidence,ranking}=rankCauses(d,rows,options);
  const verdict=verifyConclusion(d,rows,evidence,ranking,metrics,options);
  return cell(verdict,ranking,metrics);
}

export function gradeCell(x:Cell,ref:Reference,prices:Costs){
  assert.ok([...sources,'normal','defer'].includes(x.d));
  assert.ok(typeof x.l==='boolean'&&(!x.l||sources.includes(x.d)));
  assert.ok(/^uv[uvsomp]{0,4}$/.test(x.r));
  let cost=0;
  for(const m of metrics){
    const n=x.r.split(codes[m]!).length-1;
    assert.ok(n<=2);
    assert.ok(Number.isFinite(prices[m])&&prices[m]>0);
    cost+=prices[m]*n;
  }
  const correct=Number(ref.primary===x.d);
  const stated=sources.includes(x.d);
  const falseStrong=Number(!correct&&stated);
  const missed=Number(!stated&&sources.includes(ref.primary));
  return {correct,falseStrong,missed,stated:Number(stated),hit:Number(correct&&stated),
    deferred:Number(x.d==='defer'),normal:Number(x.d==='normal'),
    wrongClearance:Number(x.d==='normal'&&ref.primary!=='normal'),reads:x.r.length,cost,
    laterHit:Number(!!correct&&x.l&&ref.later==='stockout'),laterFalse:Number(x.l&&ref.later!=='stockout')};
}

export function pairedGroups<T extends {profile:number}>(rows:T[],getA:(row:T)=>number,getB:(row:T)=>number){
  const groups=new Map<number,{a:number;b:number;n:number}>();
  for(const r of rows){
    const g=groups.get(r.profile)??{a:0,b:0,n:0};
    g.a+=getA(r);g.b+=getB(r);g.n++;
    groups.set(r.profile,g);
  }
  assert.ok(groups.size);
  const v=[...groups.values()];
  const interval=pairedBootstrapDifferences(v.map(x=>x.a/x.n),v.map(x=>x.b/x.n)).map(round);
  return {groups:groups.size,delta:round(v.reduce((s,g)=>s+(g.b-g.a)/g.n,0)/groups.size),interval};
}
const keys=['correct','falseStrong','missed','reads','cost','laterHit'] as const;
type Stats=ReturnType<typeof gradeCell>;
const sum=(items:Stats[])=>Object.fromEntries((Object.keys(items[0]!) as (keyof Stats)[]).map(key=>
  [key,round(items.reduce((n,x)=>n+x[key],0))]));
export function scoreTable(rows:Row[]){
  assert.ok(rows.length);
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  const scored=rows.map(row=>{
    assert.deepEqual(Object.keys(row.values).sort(),[...methods].sort());
    const score:Record<string,Stats>={};
    for(const method of methods){
      const x=row.values[method]!;
      if(grid.includes(method))assert.ok(x.r.length<=2+Number(method.at(-1)));
      if(complete.includes(method))assert.equal(x.r,encodeReadLog(metrics));
      score[method]=gradeCell(x,row,row.prices);
    }
    return {profile:row.profile,scenario:row.scenario,score};
  });
  const totals=Object.fromEntries(methods.map(name=>[name,sum(scored.map(r=>r.score[name]!))]));
  const compare=(a:string,b:string)=>{
    const diffs=scored.map(x=>x.score[b]!.correct-x.score[a]!.correct);
    return {a,b,won:diffs.filter(x=>x>0).length,lost:diffs.filter(x=>x<0).length,
      paired:Object.fromEntries(keys.map(k=>[k,pairedGroups(scored,r=>r.score[a]![k],r=>r.score[b]![k])]))};
  };
  const contrasts=[compare('old','adaptive4'),compare('allOld','allTimeline'),
    compare('adaptiveOnly','adaptive4'),compare('timeline','adaptive4'),
    ...['fixed4','cheap4','eligible-fixed4'].map(m=>compare(m,'adaptive4'))];
  const breakdown=Object.fromEntries([...new Set(rows.map(x=>x.scenario))].map(s=>{
    const group=scored.filter(r=>r.scenario===s);
    const subset=['old','allOld','allTimeline','fixed4','cheap4','eligible-fixed4','adaptive4'];
    return [s,{n:group.length,...Object.fromEntries(subset.map(m=>[m,sum(group.map(r=>r.score[m]!))]))}];
  }));
  const v=totals.adaptive4!,old=totals.old!;
  return {n:rows.length,groups:new Set(rows.map(r=>r.profile)).size,positive:rows.filter(x=>sources.includes(x.primary)).length,
    later:rows.filter(x=>x.later).length,totals,contrasts,breakdown,
    meetsObjective:v.correct>old.correct&&v.falseStrong<=old.falseStrong};
}

export async function evaluate(data:BusinessDataset,prices:Costs){
  const values:Record<string,Cell>={};
  for(const method of agentMethods)values[method]=await agentCell(data,prices,method);
  values.allOld=allCell(data,false);
  values.allTimeline=allCell(data,true);
  return values;
}

async function study(split:Split){
  const rows:Row[]=[];
  for(const {input,label,prices} of challenge(split)){
    // The scoring method never receives profile, scenario, onset, or targets.
    const values=await evaluate(input,prices);
    rows.push({profile:label.profile,scenario:label.scenario,id:label.caseId,prices,values,
      primary:label.primary,later:label.later});
    if(rows.length%20===0)console.log(new Date().toISOString(),split,'evaluated',rows.length);
  }
  return rows;
}

async function regression(){
  const data=confirmationData();
  const archive=JSON.parse(await readFile(new URL('confirmation-first.json',root),'utf8'));
  assert.deepEqual(archive.fingerprints,fingerprints(data));
  const rows:Row[]=[];
  const costs:Costs={units_sold:1,visitors:1,stock_on_hand:1,paid_orders:1,price:1.2,promotion_active:1.1};
  for(const [i,input] of data.inputs.entries()){
    const values=await evaluate(input,costs);
    const label=data.labels[i]!;
    const first=archive.rows[i]!;
    assert.equal(first.label.caseId,label.caseId);
    assert.deepEqual(values.old,{d:first.default.decision,l:first.default.later==='stockout',r:encodeReadLog(first.default.reads)});
    rows.push({profile:label.profile,scenario:label.scenario,id:label.caseId,prices:costs,values,
      primary:label.primary,later:label.secondary});
    if(rows.length%24===0)console.log(new Date().toISOString(),'regression evaluated',rows.length);
  }
  return rows;
}

function display(summary:ReturnType<typeof scoreTable>){
  console.table(summary.totals);
  console.log('Objective met:',summary.meetsObjective);
  for(const [name,g] of Object.entries(summary.breakdown)){
    const group=g as Record<string,any>;
    console.log(name,group.old.correct,'->',group.adaptive4.correct,'/',group.n,'false',group.adaptive4.falseStrong,
      'later',group.adaptive4.laterHit);
  }
}

async function checkFile(filename:string,expectedSplit:string){
  const reference=originals.find(s=>s.file===filename&&s.split===expectedSplit);
  assert.ok(reference);
  const archive=verifyInitial(reference,await readFile(new URL(filename,root)));
  assert.equal(archive.split,expectedSplit);
  assert.equal(archive.rowsHash,digest(archive.rows));
  assert.deepEqual(archive.summary,scoreTable(archive.rows));
  assert.equal(archive.rows.length,expectedSplit==='confirmation'?960:288);
  const current=await operatorCode();

  if(expectedSplit==='confirmation'){
    let i=0;
    for(const {label,prices} of challenge('confirmation')){
      const row=archive.rows[i++];
      assert.deepEqual([row.id,row.scenario,row.primary,row.later,row.profile,row.prices],
        [label.caseId,label.scenario,label.primary,label.later,label.profile,prices]);
    }
  }else{
    const data=confirmationData();
    archive.rows.forEach((r:Row,i:number)=>{
      const label=data.labels[i]!;
      assert.deepEqual([r.id,r.scenario,r.primary,r.later,r.profile],
        [label.caseId,label.scenario,label.primary,label.secondary,label.profile]);
    });
  }
  console.log(filename,archive.source.digest===current.digest?'matches current study source':'archived source',
    archive.summary.n,'paired inputs verified');
  return archive;
}
const first='operator-study-first.json',replay='operator-regression.json';
if(import.meta.main){
  const mode=process.argv[2];
  await verifyCorpus();
  if(mode==='--check'||mode==='--reproduce'||mode==='--certify'){
    const source=await operatorCode(),startedAt=new Date().toISOString();
    if(mode!=='--certify')await checkEquivalence(source);
    const runs=[];
    for(const spec of originals){
      const {file,split}=spec;
      const saved=await checkFile(file,split);
      if(mode!=='--check'){
        const rows=split==='confirmation'?await study('confirmation'):await regression();
        const actual=digest(rows);
        assert.equal(actual,saved.rowsHash,'Measured outputs changed. Keep this as a separate study.');
        assert.equal(rows.length,spec.count);
        runs.push({...spec,actual});
      }
    }
    assert.deepEqual(await operatorCode(),source);
    if(mode==='--certify'){
      const proof={schema:'operator-equivalence-1' as const,source,previous:initialCode,
        startedAt,finishedAt:new Date().toISOString(),node:process.version,runs};
      verifyEquivalence(proof,source);
      await writeFile(certification,JSON.stringify(proof,null,2)+'\n',{flag:'wx'});
    }
    console.log('Paired results checked for',source.digest);
  }else{
    assert.ok(['--development','--record','--regression'].includes(mode!));
    const split=mode==='--record'?'confirmation':mode==='--regression'?'regression':'development';
    const source=await operatorCode(),startedAt=new Date().toISOString();
    const rows=split==='regression'?await regression():await study(split);
    const summary=scoreTable(rows);
    assert.deepEqual(await operatorCode(),source);
    if(split!=='development'){
      const out={scope:'Controlled simulations. Defer and normal are scored separately. Per-SKU matched comparisons.',
        split,node:process.version,startedAt,finishedAt:new Date().toISOString(),codes,source,rowsHash:digest(rows),summary,rows};
      await writeFile(new URL(split==='confirmation'?first:replay,root),JSON.stringify(out)+'\n',{flag:'wx'});
    }
    display(summary);
  }
}
