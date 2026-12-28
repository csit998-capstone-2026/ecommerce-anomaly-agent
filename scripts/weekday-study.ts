import assert from 'node:assert/strict';
import {hash,createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {reviewWeekdays,type WeekdayReview} from '../src/runtime/weekday-review.ts';
import type {Observation} from '../src/domain/contracts.ts';
import {validateBusinessDataset,type BusinessDataset} from '../src/data/json-tools.ts';
import {loadAggregates,dataset} from '../eval/uci-replay.ts';
import {confirmationData} from './confirmation.ts';

const conditions=['steady','minus9','minus10','minus20','weekend','trend'] as const;
const masks=['full','recentWeekends','baseWeekends','interleaved','sparse','lostHigh'] as const;
type Mask=typeof masks[number];
type Scenario=typeof conditions[number];
type Trial={profile:number;condition:Scenario;mask:Mask;key:string;input:BusinessDataset;full:boolean};
type Evaluated=Trial&{result:WeekdayReview};
const path=new URL('../eval/results/weekday-study.json',import.meta.url);
const methods=['baseline','anomaly','equal','overlap'] as const;
const stamp=(day:number)=>new Date(Date.UTC(2025,8,1+day)).toISOString().slice(0,10);
const digest=(o:unknown)=>hash('sha256',JSON.stringify(o));
const triggers=(b:number,a:number)=>10*a<=9*b;
const sum=(x:number[])=>x.reduce((a,b)=>a+b,0);

export function calendarTrials(){
  const rows:Trial[]=[];
  for(let profile=0;profile<48;profile++)for(const condition of conditions){
    const scope={schemaVersion:1 as const,caseId:'calendar-'+profile+'-'+condition,skuId:'subject-'+profile,storeId:'calendar-study'};
    const baseline=Array.from({length:28},(_,i)=>{
      const d=i%7,season=d>=5?[.5,1,2,4][profile%4]!:1;
      const level=Math.round((10+(profile*13+d*7+profile*d)%12)*season);
      return (level+[-2,1,2,-1][Math.floor(i/7)]!)*100;
    });
    const recent=baseline.map((count,i)=>{
      const pct=condition==='weekend'?(i%7>=5?60:100):condition==='trend'?
        [70,82,100,116][Math.floor(i/7)]!+[0,-4,4][profile%3]!:
        {steady:100,minus9:91,minus10:90,minus20:80}[condition];
      return (count/100)*pct;
    });
    const full=triggers(sum(baseline),sum(recent));
    const largest=new Set(recent.map((_,i)=>i).sort((i,j)=>recent[j]!-recent[i]!||i-j).slice(0,7));
    for(const mask of masks){
      const obs:Observation[]=[];
      for(const [side,data] of [baseline,recent].entries())for(const [i,value] of data.entries()){
        const d=i%7,even=Math.floor(i/7)%2===0;
        if(mask==='recentWeekends'&&side===1&&d>=5&&even||
          mask==='baseWeekends'&&side===0&&d>=5&&even||
          mask==='interleaved'&&!even&&(side===0?d>=4:d<4)||
          mask==='sparse'&&(side===0?d>3:d<3)||
          mask==='lostHigh'&&side===1&&largest.has(i))continue;
        const day=stamp(i+28*side);
        obs.push({...scope,observationId:'day-'+day,observedDate:day,source:'calendar-study',metric:'units_sold',
          unit:'items',value,status:'ok',sourceUpdatedAt:'2025-11-01T12:00:00Z',fetchedAt:'2025-11-01T12:01:00Z'});
      }
      const input=validateBusinessDataset({synthetic:true,provenance:'weekday controlled calendar',diagnosisCase:{...scope,
        baselineWindow:{start:stamp(0),end:stamp(27)},anomalyWindow:{start:stamp(28),end:stamp(55)}},observations:obs});
      rows.push({profile,condition,mask,key:[profile,condition,mask].join('/'),input,full});
    }
  }
  return rows;
}

// The independent reference enumerates available observations, assigns a
// normalized rational mass to each day, and never calls the production screen.
type Fraction=[bigint,bigint];
const add=([a,b]:Fraction,[x,y]:Fraction):Fraction=>[a*y+b*x,b*y];
const decimal=([a,b]:Fraction)=>Number(a)/Number(b);
function contrast([b,n]:Fraction,[a,m]:Fraction){
  const left=b*m,right=a*n;
  return {ratio:Number(right-left)/Number(left),triggered:10n*right<=9n*left};
}
export function reference(input:BusinessDataset){
  const c=input.diagnosisCase;
  const periods=[c.baselineWindow,c.anomalyWindow];
  const groups:number[][][]=[];
  for(const p of periods){
    const valid=input.observations.filter(r=>r.metric==='units_sold'&&r.status==='ok'&&r.value!==null&&
      r.storeId===c.storeId&&r.skuId===c.skuId&&r.caseId===c.caseId&&r.sourceUpdatedAt&&
      Date.parse(r.sourceUpdatedAt)>=Date.parse(r.observedDate)&&r.observedDate>=p.start&&r.observedDate<=p.end);
    const list=Array.from({length:7},()=>[] as number[]);
    const dates=new Set(valid.map(r=>r.observedDate));
    if(2*dates.size<1+(Date.parse(p.end)-Date.parse(p.start))/86400000)return null;
    for(const date of dates){
      const values=new Set(valid.filter(r=>r.observedDate===date).map(r=>r.value!));
      if(values.size!==1)return null;
      const dow=((Date.parse(date)/86400000+3)%7+7)%7;
      list[dow]!.push([...values][0]!);
    }
    groups.push(list);
  }
  const counts=groups.map(g=>g.map(d=>d.length));
  const means=groups.map(g=>g.map(d=>d.length?sum(d)/d.length:null));
  const averages=groups.map(g=>[BigInt(sum(g.flat())),BigInt(g.flat().length)] as Fraction);
  if(!averages[0]![0])return null;
  const raw=contrast(averages[0]!,averages[1]!).triggered;
  const joint=counts[0]!.map((_,i)=>i).filter(i=>counts.every(g=>g[i]));
  const dropped=counts.map(g=>sum(g)-sum(joint.map(i=>g[i]!)));
  const skipped=joint.length<4||counts.some((g,i)=>2*dropped[i]!>sum(g))||
    joint.every(i=>sum(groups[0]![i]!)===0);
  const ref={raw,joint,counts,means,dropped};
  if(skipped)return {...ref,models:[],points:[]};
  const weights=[
    ...counts.map(v=>joint.map(i=>v[i]!)),joint.map(()=>1),joint.map(i=>Math.min(counts[1]![i]!,counts[0]![i]!)),
  ];
  const pairs=weights.map(w=>groups.map(list=>{
    const mass=BigInt(sum(w));
    return joint.map((d,i)=>[BigInt(sum(list[d]!))*BigInt(w[i]!),BigInt(list[d]!.length)*mass] as Fraction)
      .reduce(add,[0n,1n]);
  }));
  const models=pairs.map(pair=>contrast(pair[0]!,pair[1]!));
  const points=pairs.flatMap(([b,a],i)=>pairs.slice(i+1).map(([bm,am])=>{
    const b1=add(b!,bm!),a1=add(a!,am!);
    assert.ok(decimal(b1)>0);
    return contrast(b1,a1).ratio;
  }));
  return {...ref,models,points};
}
export function checkReview(input:BusinessDataset,r:WeekdayReview){
  const ref=reference(input);
  if(!ref||!r){
    assert.ok(!ref&&!r);
    return {mixes:0,models:0};
  }
  assert.equal(r.rawTriggered,ref.raw);
  assert.equal(r.shared,ref.joint.length);
  assert.deepEqual(r.excluded,ref.dropped);
  assert.equal(r.days.length,7);
  for(const [i,day] of r.days.entries()){
    assert.equal(day.common,ref.joint.includes(i));
    assert.equal(day.baselineDays,ref.counts[0]![i]);
    assert.equal(day.anomalyDays,ref.counts[1]![i]);
    assert.equal(day.baselineMean,ref.means[0]![i]);
    assert.equal(day.anomalyMean,ref.means[1]![i]);
  }
  assert.equal(r.alternatives.length,ref.models.length);
  for(const [i,m] of r.alternatives.entries()){
    assert.equal(m.key,methods[i]);
    assert.equal(m.triggered,ref.models[i]!.triggered);
    assert.ok(Math.abs(m.ratio-ref.models[i]!.ratio)<1e-12);
  }
  const n=ref.models.filter(x=>x.triggered!==ref.raw).length;
  assert.equal(r.changed,ref.models.length?n:null);
  assert.equal(r.level,!ref.models.length?'limited':n===4?'reversal':n?'sensitive':'stable');
  for(const value of ref.points)assert.ok(r.minimum!-1e-12<=value&&r.maximum!+1e-12>=value);
  return {mixes:ref.points.length,models:ref.models.length};
}

export function describeTrials(group:Evaluated[]){
  assert.ok(group.length);
  assert.equal(new Set(group.map(x=>x.key)).size,group.length);
  assert.ok(group.every(x=>x.result));
  const comparable=group.filter(x=>x.result!.level!=='limited');
  const wrong=(x:Evaluated)=>x.result!.rawTriggered!==x.full;
  const flagged=(x:Evaluated)=>!!x.result!.changed;
  const unavailable=group.filter(x=>x.result!.level==='limited');
  const n=group.length;
  const counts=Object.fromEntries(methods.map((method,i)=>[method,comparable.filter(t=>
    t.result!.alternatives[i]!.triggered!==t.full).length]));
  return {n,comparable:comparable.length,unavailable:unavailable.length,rawErrors:group.filter(wrong).length,
    rawErrorsComparable:comparable.filter(wrong).length,alternativeErrors:counts,
    warnings:comparable.filter(flagged).length,caught:comparable.filter(x=>wrong(x)&&flagged(x)).length,
    missed:comparable.filter(x=>wrong(x)&&!flagged(x)).length,unavailableWrong:unavailable.filter(wrong).length,
    additionalWarnings:comparable.filter(x=>!wrong(x)&&flagged(x)).length,
    stable:comparable.filter(x=>x.result!.level==='stable').length,reversal:comparable.filter(x=>x.result!.level==='reversal').length,
    sensitive:comparable.filter(x=>x.result!.level==='sensitive').length};
}
const metrics=(r:WeekdayReview)=>r?{raw:r.rawTriggered,level:r.level,shared:r.shared,thin:r.thin,excluded:r.excluded,
  changed:r.changed,results:r.alternatives.map(x=>[x.key,x.ratio,x.triggered])}:null;
function groupStats(rows:Array<{result:WeekdayReview}>){
  const n=(pred:(x:NonNullable<WeekdayReview>)=>boolean)=>rows.filter(x=>x.result&&pred(x.result)).length;
  return {n:rows.length,notScreened:rows.filter(x=>!x.result).length,triggered:n(x=>x.rawTriggered),
    unavailable:n(x=>x.level==='limited'),thin:n(x=>x.thin),stable:n(x=>x.level==='stable'),
    sensitive:n(x=>x.level==='sensitive'),reversal:n(x=>x.level==='reversal'),
    disagreements:Object.fromEntries(methods.map((method,i)=>[method,n(x=>!!x.alternatives[i]&&x.rawTriggered!==x.alternatives[i]!.triggered)]))};
}
async function signature(){
  const files=['scripts/weekday-study.ts','src/runtime/weekday-review.ts','src/algorithms/sales-screen.ts',
    'src/algorithms/daily-observations.ts','src/domain/contracts.ts','src/domain/validation.ts',
    'src/data/json-tools.ts','src/assistant/evidence-focus.ts','eval/uci-replay.ts','scripts/confirmation.ts',
    'data/uci-replay/daily.csv','data/uci-replay/manifest.json','specs/002-operator-reliability/weekday-review.md'];
  const hashes=await Promise.all(files.map(async file=>[file,hash('sha256',await readFile(new URL('../'+file,import.meta.url)))]));
  return {files:Object.fromEntries(hashes),digest:digest(hashes)};
}

async function evaluate(){
  const {daily,manifest}=await loadAggregates();
  const source=await signature(),inputs=createHash('sha256'),measured=createHash('sha256');
  const checks={rows:0,models:0,mixes:0,permuted:0,replicated:0,shifted:0,scaled:0};
  const shift=(iso:string)=>new Date(Date.parse(iso)+14*86400000).toISOString();
  function audit(d:BusinessDataset){
    const {observations:o,diagnosisCase:s}=d;
    const result=reviewWeekdays(s,o);
    const probe=checkReview(d,result);
    inputs.update(JSON.stringify(d)+'\n');
    measured.update(JSON.stringify(result)+'\n');
    checks.rows++;checks.models+=probe.models;checks.mixes+=probe.mixes;
    const reverse=o.toReversed().map((r,i)=>({...r,observationId:'blind-'+i}));
    assert.deepEqual(reviewWeekdays(s,reverse),result);checks.permuted++;
    assert.deepEqual(reviewWeekdays(s,[...reverse,...o]),result);checks.replicated++;
    const move=(w:typeof s.anomalyWindow)=>({start:shift(w.start).slice(0,10),end:shift(w.end).slice(0,10)});
    const changed={...s,baselineWindow:move(s.baselineWindow),anomalyWindow:move(s.anomalyWindow)};
    assert.deepEqual(reviewWeekdays(changed,o.map(r=>({...r,observedDate:shift(r.observedDate).slice(0,10),
      sourceUpdatedAt:r.sourceUpdatedAt?shift(r.sourceUpdatedAt):null,fetchedAt:shift(r.fetchedAt)}))),result);checks.shifted++;
    const doubled=reviewWeekdays(s,o.map(r=>r.metric==='units_sold'&&r.value!==null?{...r,value:2*r.value}:r));
    assert.deepEqual(metrics(doubled),metrics(result));checks.scaled++;
    return result;
  }
  const publicRows=[...daily].map(([id,rows])=>({id,result:audit(dataset(id,rows,manifest))}));
  const internal=confirmationData().inputs.map((item,index)=>({index,result:audit(item)}));
  const synthetic=calendarTrials().map(x=>({...x,result:audit(x.input)}));
  const byMask=Object.fromEntries(masks.map(m=>[m,describeTrials(synthetic.filter(x=>x.mask===m))]));
  const byCondition=Object.fromEntries(conditions.map(c=>[c,describeTrials(synthetic.filter(x=>x.condition===c))]));
  const output={schema:'weekday-review-1',source,checks,inputsDigest:inputs.digest('hex'),resultDigest:measured.digest('hex'),
    methods,public:{source:manifest.source.doi,license:manifest.source.license,summary:groupStats(publicRows),
      rows:publicRows.map(x=>({id:x.id,result:metrics(x.result)}))},
    internal:{summary:groupStats(internal),rows:internal.map(x=>({index:x.index,result:metrics(x.result)}))},
    stress:{synthetic:true,profiles:48,summary:describeTrials(synthetic),byMask,byCondition,
      profilesDigest:Array.from({length:48},(_,i)=>digest(synthetic.filter(x=>x.profile===i).map(x=>[x.key,x.full,metrics(x.result)])))}};
  assert.deepEqual(await signature(),source);
  assert.equal(checks.rows,2076);
  assert.equal(byMask.full!.warnings+byMask.full!.rawErrors+byMask.full!.unavailable,0);
  return output;
}
if(import.meta.main){
  const mode=process.argv[2];
  assert.ok(mode==='--record'||mode==='--check');
  const run=await evaluate();
  if(mode==='--record')await writeFile(path,JSON.stringify(run)+'\n',{flag:'wx'});
  else assert.deepEqual(run,JSON.parse(await readFile(path,'utf8')));
  console.log(hash('sha256',await readFile(path)),run.checks);
  console.log('public',run.public.summary,'internal',run.internal.summary);
  console.table(run.stress.byMask,['n','comparable','rawErrors','warnings','caught','missed','unavailableWrong','additionalWarnings']);
  console.log('all controlled',run.stress.summary);
}
