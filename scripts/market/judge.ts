import assert from 'node:assert/strict';
import {scenarios,tiers,type Costs,type Truth,type Decision,type Tier} from './generate.ts';
import type {directionReview} from './robust.ts';

export const baseMethods=['prior','allOld','allTimeline','adaptive2','eligible2','cheap2',
  'adaptive4','eligible4','cheap4'] as const;
export const methods=[...baseMethods,'stable','scoreBest','scoreMatched','screen'] as const;
export type Base=typeof baseMethods[number];
type Method=typeof methods[number];
export const decisions:Decision[]=['normal','defer','traffic_decline','conversion_decline','stockout','price_or_promotion_change'];
export const names={u:'units_sold',v:'visitors',o:'paid_orders',s:'stock_on_hand',p:'price',m:'promotion_active'} as const;
export type Cell={decision:Decision;reads:string;score:number};
export type Raw={id:string;truth:Truth;costs:Costs;cells:Record<Base,Cell>;stability:ReturnType<typeof directionReview>};
type Cut=number|'retain'|'block';
type Thresholds={best:Cut;matched:Cut};
const direction=(d:Decision)=>d==='traffic_decline'||d==='conversion_decline';
const strong=(d:Decision)=>d!=='defer'&&d!=='normal';
const screen=(c:Cell)=>({...c,decision:c.decision==='normal'?'normal' as const:'defer' as const});

export function points(ref:Decision,c:Cell,costs:Costs){
  assert.ok(decisions.includes(c.decision)&&decisions.includes(ref));
  assert.ok(/^uv[uvsomp]{0,4}$/.test(c.reads));
  for(const k of new Set(c.reads))assert.ok(c.reads.split(k).length<=3,'More than one recheck of a metric');
  const correct=ref===c.decision,stated=strong(c.decision);
  const cost=[...c.reads].reduce((s,k)=>s+costs[names[k as keyof typeof names]],0);
  assert.ok(Number.isSafeInteger(cost)&&cost>0);
  return {correct:+correct,wrong:+(!correct&&stated),missed:+(!stated&&strong(ref)),stated:+stated,hit:+(correct&&stated),
    normal:+(c.decision==='normal'),defer:+(c.decision==='defer'),reads:c.reads.length,cost};
}
type Score=ReturnType<typeof points>;
const keys=['correct','wrong','missed','stated','hit','normal','defer','reads','cost'] as const satisfies readonly (keyof Score)[];
function sum(list:Score[]){
  const score={correct:0,wrong:0,missed:0,stated:0,hit:0,normal:0,defer:0,reads:0,cost:0};
  for(const row of list)for(const key of keys)score[key]+=row[key];
  return score;
}
const threshold=(c:Cell,cut:Cut)=>direction(c.decision)&&cut!=='retain'&&(cut==='block'||c.score<cut)?screen(c):c;
const stable=(r:Raw)=>direction(r.cells.adaptive4.decision)&&!r.stability?.keep?screen(r.cells.adaptive4):r.cells.adaptive4;
export function choose(rows:Raw[]):Thresholds{
  assert.ok(rows.length);
  const target=rows.filter(r=>strong(stable(r).decision)).length;
  const scores=rows.map(r=>r.cells.adaptive4).filter(c=>direction(c.decision)).map(c=>c.score);
  assert.ok(scores.every(Number.isFinite));
  const candidates:Cut[]=['retain',...new Set(scores.sort((a,b)=>a-b)),'block'];
  const grid=candidates.map((cut,i)=>{
    const q=sum(rows.map(r=>points(r.truth.primary,threshold(r.cells.adaptive4,cut),r.costs)));
    return {i,cut,...q,distance:Math.abs(target-q.stated)};
  });
  type Candidate=typeof grid[number];
  const quality=(a:Candidate,b:Candidate)=>b.correct-a.correct||a.wrong-b.wrong||a.missed-b.missed||a.i-b.i;
  return {best:grid.toSorted(quality)[0]!.cut,matched:grid.toSorted((a,b)=>a.distance-b.distance||quality(a,b))[0]!.cut};
}
export function project(r:Raw,cut:Thresholds):Record<Method,Cell>{
  const c=r.cells.adaptive4;
  return {...r.cells,stable:stable(r),scoreBest:threshold(c,cut.best),scoreMatched:threshold(c,cut.matched),screen:screen(c)};
}
function map<T extends string,V>(list:readonly T[],fn:(key:T)=>V):Record<T,V>{
  return Object.fromEntries(list.map(k=>[k,fn(k)])) as Record<T,V>;
}
export function profileStats(rows:Raw[],cut:Thresholds,target:'primary'|'loose'='primary'){
  const scores=rows.map(row=>{
    const views=project(row,cut);
    return map(methods,m=>points(row.truth[target],views[m],row.costs));
  });
  return {n:rows.length,eligible:rows.filter(r=>strong(r.truth[target])).length,
    methods:map(methods,m=>sum(scores.map(r=>r[m])))};
}
export function passes(base:Score,candidate:Score,eligible:number){
  return candidate.correct>base.correct&&candidate.wrong<base.wrong&&
    100*(candidate.missed-base.missed)<=2*eligible;
}
const round=(x:number)=>Number(x.toFixed(6))||0;
const plus=(x:number,y:number)=>x+y;
export function blocked(groups:number[][],reps=2000){
  assert.ok(groups.length===3&&groups.every(g=>g.length&&g.every(Number.isFinite))&&reps>0);
  const all=groups.flat(),value=all.reduce(plus,0)/all.length;
  // Identical random indices in every method contrast. One draw selects all scenarios of a product.
  let z=19552781;
  const samples=Array.from({length:reps},()=>{
    let total=0;
    for(const group of groups)for(let i=0;i<group.length;i++){
      z^=z<<13;z^=z>>>17;z^=z<<5;
      total+=group[Math.floor((z>>>0)*group.length/4294967296)]!;
    }
    return total/all.length;
  }).sort((a,b)=>a-b);
  const at=(q:number)=>round(samples[Math.ceil(q*reps)-1]!);
  return {value:round(value),low:at(.025),high:at(.975)};
}

const comparisons={
  timeline:['allOld','allTimeline'],adaptive2:['eligible2','adaptive2'],adaptive4:['eligible4','adaptive4'],
  order2:['cheap2','adaptive2'],order4:['cheap4','adaptive4'],combined:['prior','adaptive4'],
  stability:['adaptive4','stable'],best:['scoreBest','stable'],similar:['scoreMatched','stable']
} as const satisfies Record<string,readonly [Method,Method]>;
type Pair=keyof typeof comparisons;

export function summary(rows:Raw[],cut:Thresholds){
  const ids=[...new Set(rows.map(r=>r.truth.product))].sort((a,b)=>a-b);
  assert.ok(rows.length===ids.length*scenarios.length&&new Set(rows.map(r=>r.id)).size===rows.length);
  const perProduct=ids.map(id=>{
    const block=rows.filter(r=>r.truth.product===id);
    assert.deepEqual(block.map(r=>r.truth.scenario).sort(),[...scenarios].sort());
    assert.ok(block.every(r=>r.truth.tier===tiers[id%tiers.length]));
    return {...profileStats(block,cut),tier:block[0]!.truth.tier};
  });
  const all=profileStats(rows,cut);
  const m=all.methods;
  const pairs=map(Object.keys(comparisons) as Pair[],key=>{
    const [base,after]=comparisons[key];
    const metrics=map(['correct','wrong','missed','reads','cost'] as const,metric=>{
      const group=(t:Tier)=>perProduct.filter(r=>r.tier===t).map(r=>
        (r.methods[after][metric]-r.methods[base][metric])/r.n);
      return blocked(tiers.map(group));
    });
    return {base,after,...metrics};
  });
  const tables=map(methods,method=>map(decisions,ref=>map(decisions,answer=>
    rows.filter(r=>r.truth.primary===ref&&project(r,cut)[method].decision===answer).length)));
  const quality=(base:Score,after:Score)=>after.correct>=base.correct&&after.wrong<=base.wrong&&after.cost<base.cost;
  const criteria={candidate:passes(m.adaptive4,m.stable,all.eligible)&&passes(m.scoreBest,m.stable,all.eligible),
    timeline:m.allTimeline.correct>m.allOld.correct&&m.allTimeline.wrong<=m.allOld.wrong,
    adaptive2:quality(m.eligible2,m.adaptive2),adaptive4:quality(m.eligible4,m.adaptive4)};
  return {products:ids.length,cut,all,tables,pairs,criteria,loose:profileStats(rows,cut,'loose'),
    byTier:map(tiers,k=>profileStats(rows.filter(r=>r.truth.tier===k),cut)),
    byScenario:map(scenarios,k=>profileStats(rows.filter(r=>r.truth.scenario===k),cut))};
}
