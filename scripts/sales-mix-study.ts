import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {buildDashboard} from '../src/server.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {salesMix} from '../web/evidence-reader.js';
import {casesFor,config,scenarios,type Example} from './market/generate.ts';
import {classify} from './market/methods.ts';
import {checkMarket,saveOnce} from './market-study.ts';

const root=new URL('../',import.meta.url);
const target=new URL('eval/results/sales-mix.json',root);
type Token=Awaited<ReturnType<typeof localTokenizer>>;
export async function inspectMix(input:Example['input'],contextTokenCounter:Token){
  const inputVersion=versionOf(input),runId='run-test-'+input.diagnosisCase.caseId;
  const original=await diagnoseWithTools(input.diagnosisCase,createSnapshotReadTools(input,inputVersion),
    {synthetic:input.synthetic,provenance:input.provenance,contextTokenCounter});
  const task={...input.diagnosisCase,inputVersion,runId,status:'completed',dashboard:buildDashboard(original),
    report:{...original,runId,inputVersion}};
  return {task,result:salesMix(task)};
}

type Task=Awaited<ReturnType<typeof inspectMix>>['task'];
const order=['visitors','paid_orders','units_sold'] as const;
const add=(x:number,y:number)=>x+y;
const weekday=(s:string)=>new Date(s+'T12:00:00Z').getUTCDay();
const key=(d:string)=>weekday(d)||7;
const vector=()=>[0,0,0];

// Independent oracle, deliberately restricted to the small complete calendar
// and one source per metric used in this study. It does not use the dashboard.
export function assess(example:Example,task:Task,result:ReturnType<typeof salesMix>){
  const {truth,input}=example;
  const id=input.diagnosisCase.caseId;
  assert.equal(id,task.report.diagnosisCase.caseId);
  assert.equal(task.inputVersion,versionOf(input));
  const got=classify(task.report.verification,task.report.ranking,task.report.queriedMetrics);
  const info={id,product:truth.product,scenario:truth.scenario,decision:got.decision,order:got.reads,
    raw:truth.after-truth.before};
  if(!['v','o','u','s'].every(k=>got.reads.includes(k))){
    assert.equal(result,null);
    return {...info,state:'notRead'};
  }
  assert.ok(result);
  const daily=new Map<string,Record<string,number|null>>();
  for(const o of input.observations){
    const r=daily.get(o.observedDate)??{};
    assert.ok(!Object.hasOwn(r,o.metric));r[o.metric]=o.value;
    daily.set(o.observedDate,r);
  }
  const dates=[...daily.keys()].sort();
  assert.equal(dates.length,28);
  const first=dates.slice(0,14),second=dates.slice(14);
  const values=(d:string)=>order.map(k=>daily.get(d)![k] as number);
  function reason(d:string){
    const row=daily.get(d)!;
    if(row.stock_on_hand===0)return 'stock';
    if([...order,'stock_on_hand'].some(k=>row[k]==null))return 'data';
    return null;
  }
  const kept=(d:string,opposite:string[])=>!reason(d)&&opposite.some(t=>weekday(d)===weekday(t)&&!reason(t));
  const a=first.filter(d=>kept(d,second)),b=second.filter(d=>kept(d,first));
  const excluded:Record<string,number>={};
  for(const [window,valid,sample] of [[first,a,result.before],[second,b,result.after]] as const){
    const drops=window.filter(d=>!valid.includes(d)).map(date=>{
      const cause=reason(date)??'weekday';
      excluded[cause]=(excluded[cause]??0)+1;
      return {date,reason:cause};
    });
    assert.deepEqual(sample,{count:14,used:valid.length,excluded:drops});
  }
  const common={...info,counts:[a.length,b.length],excluded};
  const sum=(days:string[])=>vector().map((_,j)=>days.map(d=>values(d)[j]).reduce(add,0));
  const weeks=[...new Set(b.map(key))].sort((u,v)=>u-v).map(k=>{
    const ref=a.filter(d=>key(d)===k),current=b.filter(d=>key(d)===k);
    return {day:k%7,baseDays:ref.length,recentDays:current.length,base:sum(ref).map(String),recent:sum(current).map(String)};
  });
  assert.deepEqual(result.weekdays,weeks);
  const weights=b.map(d=>{
    const ref=a.filter(t=>weekday(d)===weekday(t));
    return sum(ref).map(x=>x/ref.length);
  });
  const start=vector().map((_,i)=>weights.map(w=>w[i]).reduce(add,0)),end=sum(b);
  if(a.length<7||b.length<7||[...start,...end].includes(0)){
    assert.equal(result.kind,'limited');
    assert.equal(result.reason,a.length<7||b.length<7?'coverage':'empty');
    assert.equal(result.breakdown,undefined);
    return {...common,state:'limited',reason:result.reason};
  }
  assert.equal(result.kind,'ready');
  const r=result.breakdown;
  const close=(printed:string,v:number,tolerance=.005001)=>{
    assert.match(printed,/^-?\d+\.\d{2}$/);
    assert.ok(Math.abs(Number(printed)-v)<tolerance,id+' '+printed+' vs '+v);
  };
  close(r.measured,end[2]);close(r.standardized,start[2]);
  const diverges=Math.sign(info.raw)!==Math.sign(end[2]-start[2]);
  assert.equal(result.diverges,diverges);
  const factors=([v,o,u]:number[])=>[v,o/v,u/o];
  const x=factors(start),y=factors(end),product=([v,r,q]:number[])=>v*r*q;
  const paths:number[][]=[];
  for(const first of [0,1,2])for(const last of [0,1,2]){
    if(first===last)continue;
    const p=[...x],d=vector();
    for(const i of [first,3-first-last,last]){
      const old=product(p);p[i]=y[i];d[i]=product(p)-old;
    }
    paths.push(d);
  }
  const mean=vector().map((_,i)=>paths.map(p=>p[i]).reduce(add,0)/6);
  const fixed=paths[1]!; // 0 -> 1 -> 2
  const gap=Math.max(...mean.map((v,i)=>Math.abs(v-fixed[i])));
  const contribution:string[]=[];
  for(const [i,v] of mean.entries()){
    const p=r.parts[i],alternatives=paths.map(step=>step[i]);
    close(p.from,x[i]*(i===1?100:1));close(p.to,y[i]*(i===1?100:1));
    close(p.low,Math.min(...alternatives));close(p.high,Math.max(...alternatives));
    close(p.effect,v,.010001);
    assert.equal(p.trend,Math.abs(v)<1e-9?0:Math.sign(v));
    contribution.push(p.effect);
  }
  const toCents=(s:string)=>BigInt(s.replace('.',''));
  const movement=contribution.map(toCents).reduce((s,x)=>s+x,0n);
  assert.equal(movement,toCents(r.net));assert.equal(movement,toCents(r.measured)-toCents(r.standardized));
  const negative=mean.filter(v=>v< -1e-9).length;
  return {...common,state:'ready',standardized:r.standardized,observed:r.measured,delta:r.net,contribution,
    fixed:fixed.map(n=>n.toFixed(3)),largestOrderGap:Number(gap.toFixed(5)),orderSensitive:gap>=1-1e-9,
    diverges,offset:negative>0&&mean.some(v=>v>1e-9),several:negative>1};
}

type Row=ReturnType<typeof assess>;
export function rollup(rows:Row[]){
  assert.equal(new Set(rows.map(x=>x.id)).size,rows.length,'Duplicate case');
  const ready=rows.filter(x=>x.state==='ready'),n=(test:(x:Row)=>boolean)=>ready.filter(test).length;
  return {total:rows.length,products:new Set(rows.map(x=>x.product)).size,
    ready:ready.length,notRead:rows.filter(x=>x.state==='notRead').length,limited:rows.filter(x=>x.state==='limited').length,
    excluded:n(x=>Object.keys(x.excluded!).length>0),orderSensitive:n(x=>x.orderSensitive!),
    diverges:n(x=>x.diverges!),offset:n(x=>x.offset!),several:n(x=>x.several!)};
}

async function stamp(){
  const files=['scripts/sales-mix-study.ts','test/sales-mix-study.test.ts','web/evidence-reader.js',
    'specs/002-operator-reliability/sales-mix.md','eval/results/market-manifest.json','eval/results/market-http.json'];
  return Object.fromEntries(await Promise.all(files.map(async name=>
    [name,hash('sha256',await readFile(new URL(name,root)))])));
}
async function measure(){
  const {confirmation}=await checkMarket();
  const source=await stamp();
  const http=JSON.parse(await readFile(new URL('eval/results/market-http.json',root),'utf8'));
  const cross=new Map<string,{decision:string;reads:string;inputVersion:string}>(http.rows.map((x:any)=>[x.id,x]));
  assert.equal(cross.size,39);
  const rows:Row[]=[],token=await localTokenizer();
  for(let i=0;i<config.confirmation.products;i++){
    for(const e of casesFor('confirmation',i)){
      const {task,result}=await inspectMix(e.input,token);
      const row=assess(e,task,result);
      assert.equal(confirmation.rows[rows.length]!.id,row.id);
      const live=cross.get(row.id);
      if(live){
        assert.equal(task.inputVersion,live.inputVersion);
        assert.equal(row.decision,live.decision);
        assert.equal(row.order,live.reads);
        cross.delete(row.id);
      }
      rows.push(row);
    }
    if((i+1)%24===0)console.log(i+1,'products');
  }
  assert.equal(rows.length,1248);assert.equal(cross.size,0);
  const byScenario=Object.fromEntries(scenarios.map(k=>[k,rollup(rows.filter(x=>x.scenario===k))]));
  assert.deepEqual(await stamp(),source);
  return {format:'sales-mix-1',source,matchedHttp:39,summary:rollup(rows),byScenario,rows};
}
if(import.meta.main){
  const mode=process.argv[2];
  if(!['--check','--record'].includes(mode!)||process.argv.length!==3)throw Error('Use --check or --record');
  const result=await measure();
  if(mode==='--record')await saveOnce(target,result);
  else assert.deepEqual(result,JSON.parse(await readFile(target,'utf8')));
  console.log(mode,result.summary);
}
