import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {reportChunks} from '../../src/algorithms/report-budget.ts';
import type {DiagnosisReport} from '../../src/agent/diagnose.ts';
import {methods,type Variant,type Method,type Count,scopeFor,measure,costs,choice,eligible} from './score.ts';

export const limits=[0,16,32,48,64,128,256,512,1024];
const settings=(mode:Variant)=>mode==='original'?limits:[32,1024];
const byMethod=<T>(get:(k:Method)=>T)=>Object.fromEntries(methods.map(k=>[k,get(k)])) as Record<Method,T>;
const digest=(value:unknown)=>hash('sha256',JSON.stringify(value));
type Cell=ReturnType<typeof measure>&{changed:number,retainedChanged:number};
function add<T extends object>(all:T,part:T){
  for(const key of Object.keys(part)){
    const k=key as keyof T;
    all[k]=(Number(all[k]??0)+Number(part[k])) as T[keyof T];
  }
}
export function assess(report:DiagnosisReport,mode:Variant,price:Record<Method,Count>){
  const s=scopeFor(report,mode);
  const prices=costs(s,price);
  const {counted}=prices;
  const chunks=reportChunks(s.facts);
  const lines=chunks.flatMap(c=>[c.summaryText,c.fullText]);
  const under=byMethod(k=>lines.filter(text=>prices[k](text)<counted(text)).length);
  const {present,dual,minimum}=eligible(s,counted);
  const decisions:any[]=[];
  const rows=settings(mode).map(budget=>{
    const selected=byMethod(k=>choice(s,budget,prices[k]));
    const asKey=(k:Method,detail:boolean)=>JSON.stringify(selected[k].items.map(x=>detail?[x.id,x.mode]:x.id).sort());
    const ref=asKey('counted',true),ids=asKey('counted',false);
    const cells=byMethod<Cell>(k=>({...measure(s,selected[k],budget,prices[k],counted),
      changed:Number(asKey(k,true)!==ref),retainedChanged:Number(asKey(k,false)!==ids)}));
    decisions.push(methods.map(k=>selected[k].items.map(x=>[x.id,x.mode,x.estimatedTokens])));
    return {budget,cells,feasible:Number(minimum!==null&&minimum<=budget)};
  });
  const textDigest=digest(lines.map(s=>[s,methods.map(k=>prices[k](s))]));
  return {mode,present,dual,under,rows,texts:lines.length,
    digest:digest([textDigest,s.focus,s.facts.map(e=>[e.evidenceId,e.cause,e.polarity]),decisions,rows])};
}
type Observation=ReturnType<typeof assess>;
const paired=(pairs:number[])=>({win:pairs.filter(x=>x>0).length,tie:pairs.filter(x=>x===0).length,
  loss:pairs.filter(x=>x<0).length,delta:pairs.reduce((a,b)=>a+b,0)});
export function panel(rows:Observation[]){
  assert.ok(rows.length>0&&rows.every(r=>r.mode===rows[0]!.mode));
  const under=byMethod(()=>0);
  const result={reports:rows.length,present:0,dual:0,texts:0};
  for(const x of rows){
    result.dual+=x.dual;result.present+=x.present;result.texts+=x.texts;add(under,x.under);
  }
  const budgets=settings(rows[0]!.mode).map((budget,i)=>{
    const cells=byMethod(()=>({} as Cell));let feasible=0;
    for(const x of rows){
      const row=x.rows[i]!;assert.equal(row.budget,budget);
      feasible+=row.feasible;
      for(const k of methods)add(cells[k],row.cells[k]);
    }
    const deltas=(k:Method,field:'both'|'validFull')=>paired(rows.map(r=>r.rows[i]!.cells.compact[field]-r.rows[i]!.cells[k][field]));
    const pairs=budget===32||budget===1024?byMethod(k=>({both:deltas(k,'both'),validFull:deltas(k,'validFull')})):undefined;
    return {budget,feasible,cells,...pairs?{pairs}:{}};
  });
  return {...result,under,budgets,chain:digest(rows.map(v=>v.digest))};
}

export function checkPanel(x:ReturnType<typeof panel>,mode:Variant){
  const n=x.reports;
  assert.ok(Number.isSafeInteger(n)&&n>0&&0<=x.dual&&x.dual<=x.present&&x.present<=n);
  assert.match(x.chain,/^[0-9a-f]{64}$/);
  assert.deepEqual(x.budgets.map(t=>t.budget),settings(mode));
  assert.equal(x.under.counted,0);
  for(const k of methods)assert.ok(Number.isSafeInteger(x.under[k])&&x.under[k]>=0&&x.under[k]<=x.texts);
  let prior=0;
  for(const {budget,feasible,cells,pairs} of x.budgets){
    assert.ok(prior<=feasible&&feasible<=x.dual);prior=feasible;
    assert.equal(Boolean(pairs),budget===32||budget===1024);
    for(const k of methods){
      const c=cells[k];
      assert.ok(Object.values(c).every(v=>Number.isSafeInteger(v)&&v>=0));
      assert.ok(c.charge<=n*budget&&c.overflow<=n&&c.empty+c.overflow<=n&&c.overBy>=c.overflow);
      assert.ok(c.overflow?c.overBy>0:c.overBy===0);
      assert.ok(c.both<=feasible&&c.both<=c.lead&&c.both<=c.counter);
      assert.ok(c.counter<=n-c.overflow-c.empty&&c.lead<=n-c.overflow-c.empty);
      assert.ok(c.validItems>=c.validFull&&c.validItems<=x.texts/2&&c.validItems>=c.counter+c.lead);
      assert.ok(c.changed<=n&&c.retainedChanged<=c.changed);
      if(!budget)assert.equal(c.empty,n);
      if(!x.under[k])assert.equal(c.overflow,0);
      if(pairs)for(const field of ['both','validFull'] as const){
        const pr=pairs[k][field];
        assert.equal(pr.win+pr.tie+pr.loss,n);
        assert.equal(pr.delta,cells.compact[field]-c[field]);
      }
    }
    assert.equal(cells.counted.actual,cells.counted.charge);assert.equal(cells.counted.changed,0);
  }
}

function track(r:Observation){
  const a=r.rows.find(x=>x.budget===32)!.cells,b=r.rows.find(x=>x.budget===1024)!.cells;
  return [r.dual,1,...methods.map(k=>a.compact.both-a[k].both),...methods.map(k=>b.compact.validFull-b[k].validFull)];
}
export function productIntervals(strata:Observation[][][]){
  assert.ok(strata.length>0);
  const sizes=strata.map(f=>f.length);
  const products=strata.map(family=>{
    assert.ok(family.length>0&&family[0]!.length>0);
    assert.ok(family.every(v=>v.length===family[0]!.length));
    return family.map(block=>block.map(track).reduce((a,b)=>a.map((x,i)=>x+b[i]!)));
  });
  const draws=4096,basis=methods.length;
  const yes=byMethod(()=>[] as number[]),full=byMethod(()=>[] as number[]);
  let state=9982026;
  function uniform(){
    state=(state+0x6d2b79f5)>>>0;
    let z=state;z=Math.imul(z^(z>>>15),z|1);
    z^=z+Math.imul(z^(z>>>7),z|61);
    return ((z^(z>>>14))>>>0)/4294967296;
  }
  for(let run=0;run<draws;run++){
    const total=new Array(2+2*basis).fill(0);
    for(const sample of products)for(let i=0;i<sample.length;i++){
      const row=sample[Math.floor(uniform()*sample.length)]!;
      for(let j=0;j<row.length;j++)total[j]+=row[j];
    }
    for(const [i,k] of methods.entries()){
      if(total[0])yes[k].push(total[i+2]/total[0]);
      full[k].push(total[basis+i+2]/total[1]);
    }
  }
  function interval(v:number[]){
    if(!v.length)return [null,null];
    v.sort((a,b)=>a-b);return [v[Math.floor(v.length*.025)],v[Math.ceil(v.length*.975)-1]];
  }
  return {draws,strata:sizes,nonzero:yes.counted.length,both:byMethod(k=>interval(yes[k])),full:byMethod(k=>interval(full[k]))};
}

type Criteria={cost:number,under:number,over:number,eligible:number,both:number,threshold:number,
  density:number,bytes:number,ideal:number,full:number,whole:number,digits:number,reference:number};
export function decision(x:Criteria){
  const size=x.cost<=16384;
  const bounded=x.under===0&&x.over===0;
  const balanced=x.eligible>0&&x.both>=x.threshold&&x.both>x.density&&x.both>x.bytes&&100*(x.ideal-x.both)<=x.eligible;
  const expanded=x.full>x.whole&&x.full>x.digits;
  const competitive=x.reference>0&&x.full*10>=x.reference*9;
  return {size,bounded,balanced,expanded,competitive,consider:size&&bounded&&balanced&&expanded&&competitive};
}

export function assessGate(cost:number,summaries:Record<Variant,ReturnType<typeof panel>>){
  const p=summaries.original;
  const a=p.budgets.find(t=>t.budget===32)!.cells,b=p.budgets.find(t=>t.budget===1024)!.cells;
  const x:Criteria={cost,under:Object.values(summaries).reduce((v,t)=>v+t.under.compact,0),
    over:Object.values(summaries).reduce((v,t)=>v+t.budgets.reduce((s,c)=>s+c.cells.compact.overflow,0),0),
    eligible:p.dual,both:a.compact.both,threshold:Math.max(...methods.filter(k=>k!=='counted'&&k!=='compact').map(k=>a[k].both)),
    density:a.density.both,bytes:a.bytes.both,ideal:a.counted.both,full:b.compact.validFull,whole:b.sentence.validFull,
    digits:b.numbers.validFull,reference:b.counted.validFull};
  return {measurements:x,result:decision(x)};
}
