import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {completionBoundary,nextSalesDate,readCalendar,planSalesChecks} from '../src/runtime/sales-completion.ts';
import {evaluateSales} from '../src/algorithms/sales-screen.ts';
import {validateBusinessDataset,type BusinessDataset} from '../src/data/json-tools.ts';
import type {Observation,DateWindow} from '../src/domain/contracts.ts';
import {calendarTrials} from './weekday-study.ts';
import {loadAggregates,dataset} from '../eval/uci-replay.ts';
import {completionSources,readStudy,resultPath} from '../eval/completion-source.ts';

type Trial={id:string;mask:string;group:string;full:BusinessDataset;partial:BusinessDataset};
const policies=['original','shorter','weekday','adaptive'] as const;
type Policy=typeof policies[number];
const sum=(xs:number[])=>xs.reduce((x,y)=>x+y,0);
const digest=(o:unknown)=>hash('sha256',JSON.stringify(o));
const days=(p:DateWindow)=>1+(Date.parse(p.end)-Date.parse(p.start))/86400000;
const observed=(rows:Observation[])=>sum(rows.map(r=>r.value!));

export function enumerateBoundaries(){
  let cases=0,open=0,certain=0,both=0,errors=0;
  for(let b=2;b<=5;b++)for(let a=2;a<=5;a++)for(let B=1;B<=25;B++)for(let A=0;A<=25;A++){
    const mark=(x:number,y:number)=>10*(A+y)*b<=9*(B+x)*a;
    for(const [x,y] of [[1,0],[0,1],[1,1]] as const){
      const r=completionBoundary({units:BigInt(B),days:b,missing:x},{units:BigInt(A),days:a,missing:y});
      cases++;
      if(x&&y){
        both++;
        if(r.status!=='both'||r.final!==null||r.pivot!==null||!mark(100,0)||mark(0,100))errors++;
        continue;
      }
      let n=0;
      while(n<100&&mark(x*n,y*n)!==!!x)n++;
      assert.ok(n<100);
      if(!n){
        certain++;
        if(r.status!=='certain'||r.final!==mark(0,0)||r.pivot!==null)errors++;
      }else{
        open++;
        if(r.status!=='open'||r.pivot!==String(n)||r.side!==(x?'baseline':'anomaly')||r.final!==null)errors++;
      }
    }
  }
  return {cases,open,certain,both,errors};
}
export function controlledCases():Trial[]{
  const rows=calendarTrials();
  const full=new Map(rows.filter(r=>r.mask==='full').map(r=>[r.profile+'/'+r.condition,r.input]));
  return rows.map(r=>({id:r.key,mask:r.mask,group:String(r.profile),
    full:full.get(r.profile+'/'+r.condition)!,partial:r.input}));
}
const shift=(p:DateWindow,n:number)=>new Date(Date.parse(p.start)+86400000*n).toISOString().slice(0,10);
const weekdays=(p:DateWindow,w:number)=>({start:shift(p,w*7),end:shift(p,w*7+4)});
export async function publicPairs(){
  const {daily,manifest}=await loadAggregates();
  const cases:Trial[]=[];
  const inventory={candidates:0,eligible:0,excluded:0,observed:0,unknown:0,
    products:daily.size,withPairs:0,original:{notReviewed:0,certain:0,both:0,open:0}};
  const maskCounts:Record<string,number>={};
  for(const [sku,counts] of daily){
    const d=dataset(sku,counts,manifest),c=d.diagnosisCase;
    inventory.observed+=counts.size;inventory.unknown+=d.observations.length-counts.size;
    const plan=planSalesChecks(d);
    inventory.original[plan?.boundary.status??'notReviewed']++;
    for(let w=0;w<4;w++){
      inventory.candidates++;
      const b=weekdays(c.baselineWindow,w),a=weekdays(c.anomalyWindow,w);
      for(const p of [b,a])assert.equal(new Date(p.start).getUTCDay(),1);
      const collect=(p:DateWindow)=>d.observations.filter(r=>r.observedDate>=p.start&&r.observedDate<=p.end&&
        r.status==='ok'&&r.value!==null).sort((r,s)=>r.observedDate.localeCompare(s.observedDate));
      const base=collect(b),recent=collect(a);
      if(base.length!==5||recent.length!==5){inventory.excluded++;continue}
      inventory.eligible++;
      const full=validateBusinessDataset({...d,diagnosisCase:{...c,baselineWindow:b,anomalyWindow:a},
        observations:[...base,...recent]});
      const extremes=recent.toSorted((r,s)=>r.value!-s.value!||r.observedDate.localeCompare(s.observedDate));
      const masks={recentEdges:[recent[0],recent[4]],baseEdges:[base[0],base[4]],
        bothEdges:[base[0],base[4],recent[0],recent[4]],recentExtremes:[extremes[0],extremes[4]]};
      for(const [mask,drop] of Object.entries(masks)){
        const id=sku+'/'+w+'/'+mask;
        const partial=validateBusinessDataset({...full,observations:full.observations.filter(r=>!drop.includes(r))});
        assert.equal(full.observations.length-partial.observations.length,drop.length);
        cases.push({id,group:sku,mask,full,partial});
        maskCounts[mask]=(maskCounts[mask]??0)+1;
      }
    }
  }
  inventory.withPairs=new Set(cases.map(c=>c.group)).size;
  assert.equal(cases.length,inventory.eligible*4);
  return {cases,inventory,maskCounts,publicSource:{doi:manifest.source.doi,license:manifest.source.license}};
}

// Independent ideal lower bound for nonnegative unbounded unknowns. To prove
// a decline all unknown current days are necessary. To prove its absence all
// unknown baseline days are necessary. On the other side largest-first is ideal.
export function oracle(B:number,A:number,b:number,a:number,x:number[],y:number[]){
  const base=B+sum(x),recent=A+sum(y);
  const yes=(before:number,after:number)=>10*b*after<=9*a*before;
  const trigger=yes(base,recent);
  const must=trigger?y:x,other=trigger?x:y;
  let cost=must.length;
  for(const value of other.toSorted((a,b)=>b-a)){
    if(trigger?yes(B,recent):!yes(base,A))break;
    if(trigger)B+=value;else A+=value;
    cost++;
  }
  return cost;
}

// The policy only sees the already revealed rows. Mask creation, answer
// checking and the unattainable ideal never take part in a query decision.
function step(policy:Policy,visible:BusinessDataset){
  const state=readCalendar(visible);
  if(!state)return {date:null,decision:evaluateSales(visible.diagnosisCase,visible.observations).triggered};
  const {baseline:b,anomaly:a}=state;
  const certificate=completionBoundary(b,a);
  if(certificate.final!==null)return {date:null,decision:certificate.final};
  const prior=!a.missing||(policy==='shorter'&&b.missing>0&&b.missing<a.missing);
  const group=prior?b:a;
  const date=policy==='adaptive'?nextSalesDate(b,a):policy==='weekday'?group.order[0]!.date:
    group.order.map(r=>r.date).sort()[0]!;
  assert.ok(date);
  return {date,decision:null};
}

export function simulate(trial:Trial){
  const {partial,full}=trial;
  const c=full.diagnosisCase;
  assert.deepEqual(c,partial.diagnosisCase);
  const b=days(c.baselineWindow),a=days(c.anomalyWindow);
  const base=(r:Observation)=>r.observedDate<=c.baselineWindow.end;
  const recent=(r:Observation)=>!base(r);
  const originals=new Map(full.observations.map(r=>[r.observedDate,r]));
  assert.equal(originals.size,full.observations.length);
  assert.equal(full.observations.filter(base).length,b);
  assert.equal(full.observations.filter(recent).length,a);
  assert.ok(full.observations.every(r=>r.status==='ok'&&r.metric==='units_sold'&&r.value!==null));
  const hidden=new Map(originals);
  for(const r of partial.observations){
    assert.deepEqual(hidden.get(r.observedDate),r);
    hidden.delete(r.observedDate);
  }
  const x=[...hidden.values()].filter(base).map(r=>r.value!);
  const y=[...hidden.values()].filter(recent).map(r=>r.value!);
  const B=observed(partial.observations.filter(base)),A=observed(partial.observations.filter(recent));
  const left=10*b*(A+sum(y)),right=9*a*(B+sum(x));
  assert.ok(Number.isSafeInteger(left)&&Number.isSafeInteger(right)&&B>0);
  const expected=left<=right;
  const ideal=oracle(B,A,b,a,x,y);
  let errors=0;
  const traces:string[][]=[];
  const counts={} as Record<Policy,number>;
  for(const policy of policies){
    const remaining=new Map(hidden);
    const visible={...partial,observations:partial.observations.slice()};
    const trace:string[]=[];
    for(;;){
      const next=step(policy,visible);
      if(next.date===null){
        const outstanding=Array.from(remaining.values());
        const open=expected?outstanding.some(recent):outstanding.some(base);
        const smallestB=observed(visible.observations.filter(base));
        const smallestA=observed(visible.observations.filter(recent));
        const decisive=10*b*smallestA<=9*a*smallestB;
        if(next.decision!==expected||open||decisive!==expected||trace.length<ideal)errors++;
        break;
      }
      const revealed=remaining.get(next.date);
      assert.ok(revealed,'Attempted to read something other than one still-hidden day');
      visible.observations.push(revealed);
      trace.push(next.date);
      remaining.delete(next.date);
    }
    counts[policy]=trace.length;
    traces.push(trace);
  }
  const raw=10*(b-x.length)*A<=9*(a-y.length)*B;
  return {id:trial.id,group:trial.group,mask:trial.mask,full:hidden.size,...counts,ideal,errors,expected,
    rawDiffers:raw!==expected,traceDigest:digest(traces)};
}
type Result=ReturnType<typeof simulate>;
function compare(rows:Result[],policy:Policy){
  const wins=rows.filter(r=>r.adaptive<r[policy]).length;
  const losses=rows.filter(r=>r.adaptive>r[policy]).length;
  return {wins,ties:rows.length-wins-losses,losses};
}
function totals(rows:Result[]){
  const total=(k:Policy|'ideal'|'errors'|'full')=>sum(rows.map(r=>r[k]));
  return {cases:rows.length,complete:rows.filter(r=>!r.full).length,
    changed:rows.filter(r=>r.rawDiffers).length,errors:total('errors'),full:total('full'),ideal:total('ideal'),
    original:total('original'),shorter:total('shorter'),weekday:total('weekday'),adaptive:total('adaptive'),
    early:Object.fromEntries(policies.map(k=>[k,rows.filter(r=>r[k]<r.full).length])),
    paired:Object.fromEntries(policies.slice(0,-1).map(k=>[k,compare(rows,k)]))};
}
function summarize(rows:Result[]){
  const by=(key:'mask'|'group')=>Object.fromEntries([...new Set(rows.map(r=>r[key]))].sort().map(name=>
    [name,totals(rows.filter(r=>r[key]===name))]));
  const byGroup=by('group');
  const groups=Object.values(byGroup);
  const groupResults=Object.fromEntries(policies.slice(0,-1).map(k=>[k,{
    wins:groups.filter(g=>g.adaptive<g[k]).length,ties:groups.filter(g=>g.adaptive===g[k]).length,
    losses:groups.filter(g=>g.adaptive>g[k]).length}]));
  return {summary:totals(rows),groupResults,byMask:by('mask'),byGroup};
}
type Metrics=Pick<ReturnType<typeof totals>,'adaptive'|'original'|'shorter'|'errors'>;
export function assess(synthetic:Metrics,observed:Metrics,errors:number){
  const parts=[synthetic,observed];
  const useBoundary=!errors&&parts.every(r=>!r.errors);
  const usePriority=useBoundary&&parts.every(r=>r.adaptive<=Math.min(r.original,r.shorter))&&
    parts.some(r=>r.adaptive<Math.max(r.original,r.shorter));
  return {useBoundary,usePriority};
}

async function evaluate(){
  const source=await completionSources();
  const controlled=controlledCases();
  const {cases,inventory,publicSource}=await publicPairs();
  assert.ok(cases.length>0&&controlled.length===1728);
  const grid=enumerateBoundaries();
  const fingerprints=(rows:Trial[])=>rows.map(r=>digest([r.id,r.partial.observations,r.full.observations]));
  const inputs=digest([fingerprints(controlled),fingerprints(cases)]);
  const synthetic=controlled.map(simulate),observed=cases.map(simulate);
  assert.equal(inputs,digest([fingerprints(controlled),fingerprints(cases)]));
  const first=summarize(synthetic),second=summarize(observed);
  assert.equal(first.summary.complete,288);
  assert.equal(second.summary.complete,0);
  assert.equal(first.summary.cases,1728);
  assert.equal(inventory.products,60);
  assert.equal(inventory.observed,2823);
  assert.equal(inventory.candidates,240);
  assert.deepEqual(source,await completionSources());
  return {schema:'sales-completion-1',source,inputs,publicSource,inventory,grid,
    decisions:assess(first.summary,second.summary,grid.errors),synthetic:first,observed:second,
    traceDigest:digest([synthetic,observed])};
}
if(import.meta.main){
  const mode=process.argv[2];
  assert.ok(mode==='--check'||mode==='--record');
  const run=await evaluate();
  if(mode==='--record')await writeFile(new URL('../'+resultPath,import.meta.url),JSON.stringify(run)+'\n',{flag:'wx'});
  else assert.deepEqual(run,JSON.parse((await readStudy(resultPath)).toString()));
  console.log('SHA-256',hash('sha256',await readStudy(resultPath)),run.decisions);
  console.log('Boundary checks',run.grid,'Public selection',run.inventory);
  for(const key of ['synthetic','observed'] as const){
    const {summary,groupResults,byMask}=run[key];
    console.log(key,summary,'group comparisons',groupResults);
    console.table(byMask,['cases','full','original','shorter','weekday','adaptive','ideal','errors']);
  }
}
