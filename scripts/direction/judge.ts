import assert from 'node:assert/strict';
import type {Choice,Costs} from './generate.ts';
import type {Pair,Cell} from './read.ts';

export type Trial=Pair&{costs:Costs;primary:Choice;loose:Choice;product:number;stratum:number;scenario:string};
const families=['full','adaptive'] as const;
const methods=['full','fullCut','fullRaw','fullDual','fullLate','fullGuard',
  'adaptive','adaptiveCut','existingRaw','existing','selectedRaw','selected','allOrders'] as const;
export type Method=typeof methods[number];
type Cut=number|'keep'|'block';
export type Cuts={full:Cut;adaptive:Cut};
const metrics={u:'units_sold',v:'visitors',o:'paid_orders',s:'stock_on_hand',p:'price',m:'promotion_active'} as const;
const choices:Choice[]=['defer','normal','traffic_decline','conversion_decline','stockout','price_or_promotion_change'];
const strong=(c:Choice)=>c!=='normal'&&c!=='defer';
const scoped=(c:Choice)=>c==='traffic_decline'||c==='conversion_decline';
const cutoff=(c:Cell,b:Cut):Choice=>scoped(c.decision)&&(b==='block'||typeof b==='number'&&b>c.score)?'defer':c.decision;
const keyed=<K extends string,T>(keys:readonly K[],f:(k:K)=>T)=>Object.fromEntries(keys.map(k=>[k,f(k)])) as Record<K,T>;
export function checks(r:Trial){
  assert.ok(choices.includes(r.primary)&&choices.includes(r.loose));
  for(const m of Object.values(metrics))assert.ok(Number.isSafeInteger(r.costs[m])&&r.costs[m]>0);
  for(const c of [r.full,r.adaptive,...r.extra?[r.extra]:[]]){
    const s=c.signals;
    assert.ok(choices.includes(c.decision)&&Number.isFinite(c.score));
    assert.ok(/^uv[uvospm]{0,4}$/.test(c.reads));
    for(const k of new Set(c.reads))assert.ok(c.reads.split(k).length<=3);
    assert.ok(['scope','window','unread','quality','visitors','inventory','inconsistent','other','coverage','no-decline','ready'].includes(s.tag));
    assert.equal(s.tag==='other',!scoped(c.decision));
    for(const n of [s.dualVotes,s.stockVotes])assert.ok(Number.isInteger(n)&&n>=0&&n<=7);
    for(const b of [s.joint,s.late,s.ask,s.possible])assert.equal(typeof b,'boolean');
    if(s.tag==='ready'){
      assert.ok(c.reads.includes('s'));
      assert.ok(['ok','unread','incomplete'].includes(s.orders));
      assert.equal(c.reads.includes('o'),s.orders!=='unread');
      assert.equal(s.possible,s.orders==='unread'&&!(s.late&&s.stockVotes>=6));
    }else assert.deepEqual(s,{tag:s.tag,orders:'none',joint:false,late:false,dualVotes:0,stockVotes:0,ask:false,possible:false});
    if(s.ask)assert.ok(s.possible);
    if(s.joint||s.dualVotes)assert.equal(s.orders,'ok');
    if(s.late||s.stockVotes)assert.equal(c.decision,'traffic_decline');
  }
  assert.equal(r.full.reads,'uvospm');
  assert.equal(!!r.extra,r.adaptive.signals.possible&&r.adaptive.reads.length<6);
  if(r.extra){
    assert.equal(r.extra.reads,r.adaptive.reads+'o');
    assert.equal(r.extra.decision,r.adaptive.decision);assert.equal(r.extra.score,r.adaptive.score);
    assert.ok(!r.extra.signals.possible);
  }
}
export function decide(r:Trial,k:Method,cuts:Cuts){
  const initial=k.startsWith('full')?r.full:r.adaptive;
  const next=k==='allOrders'||k.startsWith('selected')&&initial.signals.ask;
  const c=next&&r.extra?r.extra:initial;
  const raw=k.endsWith('Raw'),s=c.signals;
  const dual=s.joint&&(raw||s.dualVotes>=6),late=s.late&&(raw||s.stockVotes>=6);
  let choice=c.decision;
  if(k==='fullCut'||k==='adaptiveCut')choice=cutoff(c,k==='fullCut'?cuts.full:cuts.adaptive);
  else if(k!=='full'&&k!=='adaptive'&&((dual&&k!=='fullLate')||(late&&k!=='fullDual')))choice='defer';
  return {choice,cell:c,extra:+(initial!==c)};
}
export function measure(r:Trial,cuts:Cuts,loose=false){
  const target=loose?r.loose:r.primary;
  return keyed(methods,k=>{
    const {choice,cell,extra}=decide(r,k,cuts);
    const cost=[...cell.reads].reduce((n,c)=>n+r.costs[metrics[c as keyof typeof metrics]],0);
    const stated=strong(choice),correct=choice===target;
    return {correct:+correct,wrong:+(stated&&!correct),missed:+(!stated&&strong(target)),hit:+(stated&&correct),
      stated:+stated,defer:+(choice==='defer'),normal:+(choice==='normal'),reads:cell.reads.length,cost,extra,
      changed:+(extra&&choice!==decide(r,k==='selectedRaw'?'existingRaw':'existing',cuts).choice)};
  });
}
type Scores=ReturnType<typeof measure>;
function add(samples:Scores[],k:Method){
  const counts=keyed(Object.keys(samples[0]![k]) as (keyof Scores[Method])[],x=>samples.reduce((n,r)=>n+r[k][x],0));
  const n=samples.length;
  return {...counts,coverage:counts.stated/n,precision:counts.stated?counts.hit/counts.stated:null};
}
export function totals(rows:Trial[],cuts:Cuts,loose=false){
  assert.ok(rows.length);
  const values=rows.map(r=>measure(r,cuts,loose));
  return {n:rows.length,eligible:rows.filter(x=>strong(loose?x.loose:x.primary)).length,methods:keyed(methods,k=>add(values,k))};
}
export function calibrate(rows:Trial[]):Cuts{
  assert.ok(rows.length);
  return keyed(families,k=>{
    const thresholds:Cut[]=['keep',...new Set(rows.filter(r=>scoped(r[k].decision)).map(r=>r[k].score).sort((a,b)=>a-b)),'block'];
    return thresholds.map(cut=>{
      let correct=0,wrong=0,missed=0;
      for(const r of rows){
        const v=cutoff(r[k],cut);
        if(v===r.primary)correct++;
        else if(strong(v))wrong++;
        else if(strong(r.primary))missed++;
      }
      return {cut,correct,wrong,missed};
    }).sort((a,b)=>b.correct-a.correct||a.wrong-b.wrong||a.missed-b.missed)[0]!.cut;
  });
}
type Counts=Pick<Scores[Method],'correct'|'wrong'|'missed'|'reads'|'cost'>;
export function adopt(x:Counts,base:Counts,threshold:Counts,raw:Counts,eligible:number){
  return [base,threshold].every(y=>x.correct>y.correct&&x.wrong<y.wrong&&100*(x.missed-y.missed)<=2*eligible)&&
    x.correct>=raw.correct&&x.wrong<=raw.wrong&&(x.correct>raw.correct||x.wrong<raw.wrong);
}
export function saveCost(x:Counts,y:Counts){
  return x.correct>=y.correct&&x.wrong<=y.wrong&&x.reads<y.reads&&x.cost<y.cost;
}
export function flags(batch:ReturnType<typeof totals>){
  const {eligible,methods:m}=batch;
  return {m4:adopt(m.fullGuard,m.full,m.fullCut,m.fullRaw,eligible),
    m5:adopt(m.selected,m.adaptive,m.adaptiveCut,m.selectedRaw,eligible),savings:saveCost(m.selected,m.allOrders)};
}

const paired={fullGuard:'full',selected:'adaptive',vsAll:'allOrders',vsFullRaw:'fullRaw',vsSelectedRaw:'selectedRaw'} as const;
export function intervals(rows:Trial[],cuts:Cuts){
  const strata=Array.from({length:12},()=>new Map<number,Trial[]>());
  for(const r of rows){
    const groups=strata[r.stratum]!;
    if(!groups.has(r.product))groups.set(r.product,[]);
    groups.get(r.product)!.push(r);
  }
  const clusters=strata.map(groups=>{
    assert.ok(groups.size&&groups.size===strata[0]!.size);
    return Array.from(groups.values(),group=>{
      assert.equal(group.length,18);
      return totals(group,cuts).methods;
    });
  });
  const names=Object.keys(paired) as (keyof typeof paired)[];
  const keys=['correct','wrong','missed','reads','cost','extra'] as const;
  const result=keyed(names,()=>keyed(keys,()=>[] as number[]));
  let seed=199843;
  for(let n=0;n<2000;n++){
    const sample=clusters.flatMap(g=>g.map(()=>{
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      return g[Math.floor(seed/4294967296*g.length)]!;
    }));
    for(const name of names){
      const a=name==='fullGuard'||name==='vsFullRaw'?'fullGuard':'selected',b=paired[name];
      for(const key of keys){
        const scale=['reads','cost','extra'].includes(key)?1:100;
        result[name][key].push(sample.reduce((s,g)=>s+g[a][key]-g[b][key],0)*scale/rows.length);
      }
    }
  }
  return keyed(names,n=>keyed(keys,key=>{
    const data=result[n][key].sort((a,b)=>a-b);
    return [data[49]!,data[1949]!] as const;
  }));
}
