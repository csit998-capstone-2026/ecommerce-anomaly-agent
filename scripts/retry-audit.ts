import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {profile,scenario,legacy,states,type Scenario,type Batch} from './retry-budget/sample.ts';

// Second implementation, sharing only the quote scenarios. No controller, chooser,
// scorer or roll-up is invoked. The rates in all three batches are integer ppm.
const basic=['reference','conservative','average','half','single','balanced'] as const;
const names=[...basic,'previousRetry','previousBoth','oracle'] as const;
type Name=typeof names[number];
type Offer=Scenario['before'][number];
type Stage=Batch|'legacy';
type Line=Record<string,any>;
const seal=(x:unknown)=>hash('sha256',JSON.stringify(x));
const D=1_000_000;
const scale=D*D;
const order=(a:string,b:string)=>a===b?0:a<b?-1:1;
const prob=(x:Offer)=>{
  const u=Math.round(x.p*D);
  assert.ok(u>0&&u<D&&u/D===x.p);
  return u;
};
function near(a:number,b:number,bound=1.51e-12){
  assert.ok(Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=bound,'mismatch '+a+' vs '+b);
}
function best<T>(choices:T[],key:(x:T)=>(number|string)[]){
  assert.ok(choices.length);
  return choices.map(v=>({v,k:key(v)})).sort((a,b)=>{
    for(let i=0;i<a.k.length;i++)if(a.k[i]!==b.k[i])return a.k[i]!<b.k[i]!?-1:1;
    return 0;
  })[0]!.v;
}
export function recoverRow(line:string){
  const row=JSON.parse(line);
  assert.deepEqual(Object.keys(row.methods),names);
  const previous=new Map<string,Line>();
  for(const name of names){
    const v=row.methods[name];
    if(typeof v==='string'){
      assert.ok(previous.has(v));
      row.methods[name]=structuredClone(previous.get(v)!);
    }else{
      assert.ok(v&&typeof v==='object'&&!Array.isArray(v));
      previous.set(name,v);
    }
  }
  return row;
}

// Compare complete one- or two-attempt plans. The initial quote is binding
// only for the first step. The ordinary policy caps its target at 98%.
function primary(s:Scenario,joint=false){
  const options=s.before.filter(o=>o.cost<=s.budget);
  if(!options.length)return;
  const plans=options.flatMap(x=>[undefined,...options.filter(y=>x!==y&&x.cost+y.cost<=s.budget)]
    .map(y=>({x,y})));
  return best(plans,({x,y})=>{
    const a=prob(x),b=y?prob(y):0;
    const p=joint&&x.group!=null&&y?.group===x.group?Math.max(a,b)*D:scale-(D-a)*(D-b);
    const bill=x.cost*D+(D-a)*(y?.cost??0);
    const k=Math.round(p/1000);
    return [-Math.min(980000000,k),bill,-k,x.cost+(y?.cost??0),x.id,y?2:1,y?.id??''];
  }).x;
}
function remaining(s:Scenario,x:Offer){
  return s.after.filter(o=>o.id!==x.id&&o.cost+x.cost<=s.budget);
}
function ordinary(all:Offer[],prior?:Offer){
  if(!all.length)return;
  const adjusted=(o:Offer)=>prior?.group!=null&&prior.group===o.group?
    Math.max(0,prob(o)-prob(prior))/(D-prob(prior)):prob(o)/D;
  const apply=all.every(o=>o.group!=null)&&all.some(o=>adjusted(o)>0);
  return best(all,o=>{
    const q=Math.round((apply?adjusted(o):prob(o)/D)*1e9);
    return [-Math.min(q,980000000),o.cost,-q,o.id];
  });
}
function truth(s:Scenario,x?:Offer,y?:Offer){
  if(!x)return {chance:0,bill:0};
  const a=s.truth.find(q=>q.id===x.id)!,b=y?s.truth.find(q=>q.id===y.id):undefined;
  const good=prob(a),backup=b?prob(b):0;
  const solo=scale-(D-good)*(D-backup);
  const together=b&&a.group===b.group?Math.max(good,backup)*D:solo;
  const chance=solo*(4-4*s.theta)+together*(4*s.theta);
  const bill=x.cost*D+(y?.cost??0)*(D-good);
  assert.ok(Number.isSafeInteger(chance)&&Number.isSafeInteger(bill));
  return {chance,bill};
}
type Path={x?:Offer;y?:Offer};
const repeat=(x?:Offer,y?:Offer):Path[]=>Array.from({length:64},()=>({x,y}));
function strategies(s:Scenario){
  const x=primary(s),live=x?remaining(s,x):[],reference=ordinary(live);
  const choices=Object.fromEntries(names.map(key=>[key,repeat(x,reference)])) as Record<Name,Path[]>;
  if(x)choices.previousRetry=repeat(x,ordinary(live,x));
  const alt=primary(s,true);
  if(alt)choices.previousBoth=repeat(alt,ordinary(remaining(s,alt),alt));
  const cap=reference?.cost??0;
  const bounded=live.filter(q=>q.cost<=cap).sort((a,b)=>order(a.id,b.id));
  let pairs=0;
  if(!x||!bounded.length)return {choices,pairs,cap};
  choices.oracle=repeat(x,best(bounded,q=>[-truth(s,x,q).chance,q.cost,q.id]));
  if([x,...bounded].some(o=>o.group==null))return {choices,pairs,cap};

  const rows=bounded.map(y=>{
    const a=prob(x),b=prob(y),i=scale-(D-a)*(D-b),j=x.group===y.group?D*Math.max(a,b):i;
    return {y,i,j};
  });
  const I=best(rows,o=>[-o.i,o.y.cost,-o.j,o.y.id]);
  const J=best(rows,o=>[-o.j,o.y.cost,-o.i,o.y.id]);
  choices.conservative=repeat(x,J.y);
  choices.average=repeat(x,best(rows,o=>[-o.i-o.j,o.y.cost,o.y.id]).y);
  const halves=[I.y,J.y].sort((a,b)=>order(a.id,b.id));
  choices.half=Array.from({length:64},(_,n)=>({x,y:halves[Math.floor(n/32)]!}));
  // Exhaust every pair, including dominated paths in the same failure class.
  function combination(a:typeof I,b:typeof I,n:number){
    const di=64*I.i-n*a.i-(64-n)*b.i,dj=64*J.j-n*a.j-(64-n)*b.j;
    return {a,b,n,rank:[Math.max(di,dj),di+dj,n*a.y.cost+(64-n)*b.y.cost,a===b?1:2,a.y.id,n,b.y.id]};
  }
  const singles=rows.map(a=>combination(a,a,64));
  const pool=[...singles];
  for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++)for(let n=1;n<64;n++){
    pool.push(combination(rows[i]!,rows[j]!,n));pairs++;
  }
  for(const k of ['single','balanced'] as const){
    const {a,b,n}=best(k==='single'?singles:pool,c=>c.rank);
    choices[k]=Array.from({length:64},(_,j)=>({x,y:(j<n?a:b).y}));
  }
  return {choices,pairs,cap};
}

const counted=['good','cost','reads','initialFailed','withoutRetry','over','better','worse'] as const;
const rates=['success','expected','uniform','uniformCost'] as const;
const ordinaryMetrics=['reference','conservative','average','half','single','balanced','oracle'];
export function checkRetryRow(s:Scenario,row:Line){
  const {choices,pairs,cap}=strategies(s);
  const first=choices.reference[0]!.x,reference=choices.reference[0]!.y;
  const weights=new Map<string,number>();
  for(const {y} of choices.balanced)if(y)weights.set(y.id,(weights.get(y.id)??0)+1);
  const mixed=weights.size>1,n=s.actual.length;
  const indices=s.actual.map(r=>first?
    hash('sha256',JSON.stringify(['retry-budget.v1',r.version,r.metric,first.id]),'buffer')[0]!&63:0);
  const firstWeight=weights.values().next().value!;
  const deviation=mixed?Math.abs(indices.filter(i=>i<firstWeight).length/n-firstWeight/64):0;
  const pairsIn=(list:Offer[])=>list.flatMap((v,i)=>list.slice(i+1).map(w=>w.group===v.group));
  const mislabeled=JSON.stringify(pairsIn(s.before))!==JSON.stringify(pairsIn(s.truth));
  const {methods:stats,deviation:stored,...context}=row;
  assert.deepEqual(context,{index:s.index,layer:s.layer,state:s.state,n,first:first?.id??null,cap,reference:reference?.id??null,
    split:mixed,mislabeled,budget:s.budget,firstCost:first?.cost??0,weights:mixed?Array.from(weights,([id,n])=>({id,n})):[],inputs:seal(s)});
  near(deviation,stored);
  const index=new Map(s.truth.map((v,i)=>[v.id,i]));
  const base:number[][]=[];
  function verifyMethod(k:Name){
    const paths=choices[k],actual=indices.map(i=>paths[i]!);
    const choicesMade:string[][]=[],simulation:number[][]=[];
    const distribution=new Map<string,number>();
    const sums={good:0,cost:0,reads:0,initialFailed:0,withoutRetry:0,over:0,better:0,worse:0};
    for(let j=0;j<n;j++){
      const {x,y}=actual[j]!;
      const ids=x?(y?[x.id,y.id]:[x.id]):[];
      const max=(x?.cost??0)+(y?.cost??0);
      assert.ok(max<=s.budget&&(!y||y.id!==x?.id));
      if(x)assert.ok(s.before.includes(x));
      if(y)assert.ok(s.after.includes(y));
      const ok=s.actual[j]!.ok;
      const retry=x&&!ok[index.get(x.id)!];
      const used=x?(retry&&y?2:1):0;
      const charge=(x?.cost??0)+(retry&&y?y.cost:0);
      const good=Number(ids.some(id=>ok[index.get(id)!]));
      choicesMade.push(ids);const trial=[good,used,charge];simulation.push(trial);
      if(k==='reference')base.push(trial);
      const control=base[j]!;
      if(ordinaryMetrics.includes(k)){
        assert.equal(x,first);assert.equal(used,control[1]);
        assert.ok(charge<=control[2]!&&(y?.cost??0)<=cap);
      }
      sums.good+=good;sums.cost+=charge;sums.reads+=used;
      if(retry){sums.initialFailed++;if(!y)sums.withoutRetry++}
      if(charge>control[2]!)sums.over++;
      if(good>control[0]!)sums.better++;
      if(good<control[0]!)sums.worse++;
      const key=ids.join('>');
      distribution.set(key,(distribution.get(key)??0)+1);
    }
    const totals=(list:Path[])=>{
      const records=list.map(({x,y})=>truth(s,x,y));
      const sum=records.reduce((v,r)=>v+r.chance,0),bill=records.reduce((v,r)=>v+r.bill,0);
      assert.ok(Number.isSafeInteger(sum)&&Number.isSafeInteger(bill));
      return [sum/(list.length*4*scale),bill/(list.length*D)] as const;
    };
    const [success,expected]=totals(actual),[uniform,uniformCost]=totals(paths);
    const exact={...sums,options:[...distribution].sort(([a],[b])=>order(a,b)),selection:seal(choicesMade),result:seal(simulation)};
    const ref={...stats[k]};
    const metrics={success,expected,uniform,uniformCost};
    for(const name of rates){near(ref[name],metrics[name]);delete ref[name]}
    assert.deepEqual(ref,exact,k);
    return {...exact,...metrics};
  }
  assert.deepEqual(Object.keys(stats),names);
  const results=Object.fromEntries(names.map(name=>[name,verifyMethod(name)])) as Record<Name,ReturnType<typeof verifyMethod>>;
  return {profile:s.index,state:s.state,inputCount:n,comparisons:n*names.length,pairs,results,mixed,mislabeled,deviation,
    noFirst:!first,noBackup:!!first&&!reference};
}

type Verified=ReturnType<typeof checkRetryRow>;
const total=(v:number[])=>v.reduce((a,b)=>a+b,0);
const mean=(v:number[])=>total(v)/v.length;

// Same stratified resampling protocol, evaluated independently from the control
// flow used when the frozen files were produced. Keep the configuration as unit.
function interval(gains:number[],strata:number){
  let state=843107;
  const rng=()=>{
    const a=state^(state<<13),b=a^(a>>>17);
    state=(b^(b<<5))>>>0;return state/2**32;
  };
  const sample:number[]=[];
  const per=gains.length/strata;
  assert.ok(Number.isInteger(per));
  for(let it=0;it<2000;it++){
    let x=0;
    for(let s=0;s<strata;s++)for(let i=0;i<per;i++)x+=gains[s+strata*Math.floor(per*rng())]!;
    sample.push(x/gains.length);
  }
  sample.sort((a,b)=>a-b);
  return [sample[50]!,sample[1950]!] as const;
}

function checkTotals(rows:Verified[],view:Line){
  const n=total(rows.map(x=>x.inputCount));
  for(const [k,v] of Object.entries({n,profiles:rows.length,split:rows.filter(x=>x.mixed).length,
    noFirst:rows.filter(x=>x.noFirst).length,noBackup:rows.filter(x=>x.noBackup).length,
    mislabeled:rows.filter(x=>x.mislabeled).length}))assert.equal(v,view[k],k);
  const split=rows.filter(x=>x.mixed).map(x=>x.deviation);
  near(split.length?mean(split):0,view.meanShift);near(Math.max(...split,0),view.maxShift);
  assert.deepEqual(Object.keys(view.methods),names);
  for(const name of names){
    const ref=view.methods[name];
    const results=rows.map(r=>r.results[name]);
    for(const key of counted)assert.equal(ref[key],total(results.map(x=>x[key])),name+' '+key);
    for(const key of rates)near(ref[key],mean(results.map(x=>x[key])));
    near(ref.rate,ref.good/n);near(ref.meanCost,ref.cost/n);
  }
  const gain=mean(rows.map(x=>x.results.balanced.success-x.results.reference.success));
  near(gain,view.gain,2.5e-12);
  return gain;
}

export function auditBatch(batch:Stage,text:string,view:Line){
  const old=batch==='legacy';
  const n=old?96:batch==='development'?64:320;
  const conditions=old?['independent','common'] as const:states;
  assert.equal(batch,view.batch);assert.equal(n,view.profiles);
  assert.equal(hash('sha256',text),view.raw);
  assert.deepEqual(Object.keys(view.cases),conditions);
  const lines=text.trimEnd().split('\n');
  assert.equal(lines.length,n*conditions.length);
  const rows:Verified[]=[];
  const examples=old?legacy():[];
  for(let index=0;index<n;index++){
    const input=batch==='legacy'?null:profile(batch,index);
    for(const k of conditions){
      const item=input?scenario(input,k):examples[index]![k as 'independent'|'common'];
      rows.push(checkRetryRow(item,recoverRow(lines[rows.length]!)));
    }
  }
  const by=(k:string)=>rows.filter(x=>x.state===k);
  const common=by('common'),independent=by('independent');
  const gains=conditions.map(k=>checkTotals(by(k),view.cases[k]));
  assert.deepEqual(Object.keys(view.primary),basic);
  assert.deepEqual(Object.keys(view.paired),basic);
  const gap=(k:Name,field:'success'|'uniform')=>common.map((c,i)=>{
    const lost=(x:Verified)=>x.results.oracle[field]-x.results[k][field];
    return Math.max(0,lost(c),lost(independent[i]!));
  });
  const reference=gap('balanced','success');
  const lower:Partial<Record<Name,number>>={},effect:Partial<Record<Name,number>>={};
  for(const k of basic){
    const risk=gap(k,'success');
    near(mean(risk),view.primary[k].actual,2.5e-12);
    near(mean(gap(k,'uniform')),view.primary[k].uniform,2.5e-12);
    const delta=risk.map((x,i)=>x-reference[i]!);
    const paired=view.paired[k];
    effect[k]=mean(delta);near(effect[k]!,paired.difference,3.5e-12);
    const good=delta.filter(v=>v>1e-12).length,bad=delta.filter(v=>v< -1e-12).length;
    assert.deepEqual([good,bad,n-good-bad],[paired.better,paired.worse,paired.tied]);
    const [a,b]=interval(delta,old?4:16);
    lower[k]=a;
    near(a,paired.interval[0],3.5e-12);near(b,paired.interval[1],3.5e-12);
  }
  if(old)assert.equal(view.decision,null);
  else{
    const minimum=Math.min(...gains.filter((_,i)=>conditions[i]!=='missing'));
    const zero=rows.every(r=>basic.every(k=>r.results[k].over===0));
    const fallback=by('missing').every(x=>x.results.balanced.selection===x.results.reference.selection);
    const v=view.decision.values;
    assert.equal(zero,v.zeroBreaches);assert.equal(fallback,v.missingMatches);
    near(minimum,v.worst,2.5e-12);near(lower.reference!,v.referenceLower,3.5e-12);near(lower.single!,v.singleLower,3.5e-12);
    near(effect.reference!,v.gain,3.5e-12);near(effect.half!,v.halfGain,3.5e-12);
    const required={gain:effect.reference!>=.001,referenceLower:lower.reference!>0,singleLower:lower.single!>0,
      halfGain:effect.half!>0,zeroBreaches:zero,missingMatches:fallback,worst:minimum>=-.005};
    const failed=Object.entries(required).filter(([,ok])=>!ok).map(([k])=>k);
    assert.deepEqual(failed,view.decision.failed);assert.equal(failed.length===0,view.decision.passed);
  }
  return {profiles:n,rows:rows.length,comparisons:total(rows.map(x=>x.comparisons)),
    pairs:total(rows.map(x=>x.pairs)),perThousand:mean(reference)*1000};
}

if(import.meta.main){
  assert.deepEqual(process.argv.slice(2),['--check']);
  const bytes=(key:string)=>readFile('eval/results/retry-'+key,'utf8');
  const plan=hash('sha256',await bytes('plan.json'));
  for(const key of ['development','confirmation','legacy'] as const){
    const summary=JSON.parse(await bytes(key+'.json'));
    assert.equal(summary.plan,plan);
    console.log(key,auditBatch(key,await bytes(key+'.ndjson'),summary));
  }
}
