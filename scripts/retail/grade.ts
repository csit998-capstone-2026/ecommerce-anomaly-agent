import assert from 'node:assert/strict';
import {states,type Signal} from './case.ts';

export const comparisons=['none','all','total','latest','both','median','weighted','steady','weakest','pooled'] as const;
type Strategy=typeof comparisons[number];
export type Goal='both'|'total';
type Outcome=Record<Goal,boolean>;
export type Example={signal:Signal;outcome:Outcome};
export type Parameter={threshold:number;weight:number};
type Count={n:number;both:number;total:number};
export type Grid=Parameter&{positive:number;selected:number;correct:number};
const eligible=(v:Signal)=>20*v.X>9*v.B&&20*v.Y>9*v.B;
const test=(v:Signal,p:Parameter)=>2*((100-p.weight)*v.X+p.weight*v.Y)>v.B*p.threshold;
const ids=(s:Signal[])=>new Set(s.map(x=>x.sku));
export function classify(items:Signal[],p:Parameter){
  assert.equal(ids(items).size,items.length);
  const stable=items.filter(v=>v.state==='steady');
  const group=items.filter(eligible);
  assert.ok(stable.every(eligible));
  // Select within a single shop, period and density group. The sort key and
  // the count to retain never use data from the subsequent two weeks.
  function top(score:(v:Signal)=>number){
    return ids(group.toSorted((a,b)=>score(b)*a.B-score(a)*b.B||
      (a.sku<b.sku?-1:a.sku>b.sku?1:0)).slice(0,stable.length));
  }
  return {none:new Set<string>(),all:ids(items),
    total:ids(items.filter(v=>10*(v.X+v.Y)>9*v.B)),latest:ids(items.filter(v=>20*v.Y>9*v.B)),
    both:ids(group),median:ids(items.filter(v=>v.median)),weighted:ids(items.filter(v=>test(v,p))),
    steady:ids(stable),weakest:top(v=>Math.min(v.X,v.Y)),pooled:top(v=>v.X+v.Y)};
}
const settings=[0,25,50,75,100].flatMap(weight=>Array.from({length:11},(_,k)=>({weight,threshold:80+5*k})));
export function gradeGrid(rows:Example[]){
  return settings.map(p=>{
    let positive=0,selected=0,correct=0;
    for(const {signal,outcome} of rows){
      positive+=Number(outcome.both);
      if(test(signal,p)){selected++;correct+=Number(outcome.both)}
    }
    return {...p,positive,selected,correct};
  });
}
export function choose(grid:Grid[]):Parameter{
  assert.equal(grid.length,settings.length);
  for(const [i,g] of grid.entries()){
    assert.deepEqual({weight:g.weight,threshold:g.threshold},settings[i]);
    assert.ok([g.positive,g.selected,g.correct].every(v=>Number.isSafeInteger(v)&&v>=0));
    assert.ok(g.correct<=Math.min(g.positive,g.selected));assert.equal(g.positive,grid[0]!.positive);
  }
  const denom=(v:Grid)=>v.positive+v.selected||1;
  const errors=(v:Grid)=>v.selected-v.correct;
  const {weight,threshold}=grid.toSorted((a,b)=>
    b.correct*denom(a)-a.correct*denom(b)||errors(a)-errors(b)||
    Math.abs(a.weight-50)-Math.abs(b.weight-50)||Math.abs(a.threshold-90)-Math.abs(b.threshold-90)||
    a.weight-b.weight||a.threshold-b.threshold)[0]!;
  return {weight,threshold};
}
const empty=():Count=>({n:0,both:0,total:0});
function add(c:Count,o:Outcome){
  c.n++;c.both+=Number(o.both);c.total+=Number(o.total);
}
const round=(v:number)=>Math.round(1e9*v)/1e9;
const pairs=()=>({groups:0,weight:0,steady:0,other:0,both:0,total:0});
export function exactPairs(rows:Example[]){
  const buckets=new Map<string,[Count,Count]>();
  for(const {signal:v,outcome} of rows){
    if(!eligible(v))continue;
    const key=[v.B,v.X,v.Y].join('/');
    if(!buckets.has(key))buckets.set(key,[empty(),empty()]);
    add(buckets.get(key)![v.state==='steady'?0:1],outcome);
  }
  const p=pairs();
  for(const key of [...buckets.keys()].sort()){
    const [a,b]=buckets.get(key)!;
    const w=Math.min(a.n,b.n);
    if(!w)continue;
    p.weight+=w;p.groups++;p.steady+=a.n;p.other+=b.n;
    p.both+=w*(a.both/a.n-b.both/b.n);p.total+=w*(a.total/a.n-b.total/b.n);
  }
  p.both=round(p.both);p.total=round(p.total);
  return p;
}
function groups<K extends string>(keys:readonly K[]){
  return Object.fromEntries(keys.map(k=>[k,empty()])) as Record<K,Count>;
}
export function score(rows:Example[],param:Parameter){
  const selected=classify(rows.map(v=>v.signal),param);
  const methods=groups(comparisons),statuses=groups(states);
  const population=empty();
  for(const {signal,outcome} of rows){
    assert.ok(!outcome.both||outcome.total);
    add(population,outcome);
    add(statuses[signal.state],outcome);
    for(const k of comparisons)if(selected[k].has(signal.sku))add(methods[k],outcome);
  }
  return {population,methods,statuses,pairs:exactPairs(rows)};
}
export type Summary=ReturnType<typeof score>;
export type Cell={shop:number;slot:number;data:Summary};
const sum=(rows:Count[])=>rows.reduce((v,r)=>({n:v.n+r.n,both:v.both+r.both,total:v.total+r.total}),empty());
export function summary(rows:Summary[]):Summary{
  const methods=groups(comparisons),statuses=groups(states);
  for(const k of comparisons)methods[k]=sum(rows.map(r=>r.methods[k]));
  for(const k of states)statuses[k]=sum(rows.map(r=>r.statuses[k]));
  const joint=pairs();
  for(const r of rows)for(const k of Object.keys(joint) as (keyof typeof joint)[])joint[k]+=r.pairs[k];
  joint.both=round(joint.both);joint.total=round(joint.total);
  return {methods,statuses,pairs:joint,population:sum(rows.map(v=>v.population))};
}
const ratio=(n:number,d:number)=>d?n/d:null;
export function calculate(pred:Count,pop:Count,g:Goal){
  return {precision:ratio(pred[g],pred.n),recall:ratio(pred[g],pop[g]),f1:ratio(2*pred[g],pred.n+pop[g]),
    falsePositive:pred.n-pred[g],missed:pop[g]-pred[g]};
}
function improvement(v:Summary,k:Strategy,g:Goal){
  const a=v.methods.steady,b=v.methods[k];
  return ratio(a[g]*b.n-b[g]*a.n,a.n*b.n);
}
function parts(cells:Cell[],key:'slot'|'shop',g:Goal){
  const group=Map.groupBy(cells,c=>c[key]);
  const rows=[...group.keys()].sort((a,b)=>a-b).map(index=>{
    const current=summary(group.get(index)!.map(c=>c.data));
    const rest=summary(cells.filter(c=>c[key]!==index).map(c=>c.data));
    const less=(v:Summary)=>({both:improvement(v,'both',g),weakest:improvement(v,'weakest',g),pooled:improvement(v,'pooled',g)});
    return {index,change:less(current),excluded:less(rest)};
  });
  return {rows,wins:rows.filter(r=>r.change.both!==null&&r.change.both>0).length};
}
type Base={improvement:number|null;retention:number|null;slots:number;stores:number};
type Control={improvement:number|null;positive:number;usable:number};
export function gate(v:Base,a:Control,b:Control){
  const stricter=v.improvement!==null&&v.improvement>=.05&&v.retention!==null&&v.retention>=.5&&v.slots>=5&&v.stores>=8;
  return {stricter,extra:stricter&&[a,b].every(x=>x.improvement!==null&&x.improvement>=.02&&x.positive*2>x.usable)};
}
export function formula(cells:Cell[],g:Goal){
  const overall=summary(cells.map(c=>c.data));
  const slot=parts(cells,'slot',g),store=parts(cells,'shop',g);
  const base={improvement:improvement(overall,'both',g),retention:ratio(overall.methods.steady[g],overall.methods.both[g]),
    slots:slot.wins,stores:store.wins};
  function beyond(k:'weakest'|'pooled'){
    const diffs=cells.map(c=>improvement(c.data,k,g)).filter((v):v is number=>v!==null);
    return {improvement:improvement(overall,k,g),positive:diffs.filter(x=>x>0).length,usable:diffs.length};
  }
  const weakest=beyond('weakest'),pooled=beyond('pooled');
  return {base,weakest,pooled,slot:slot.rows,store:store.rows};
}
