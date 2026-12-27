import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {screen,weekly,postOutcome,phases,states,type Phase} from './case.ts';
import {choose,gradeGrid,gate,score,summary,comparisons,formula,type Parameter,type Example,type Summary} from './grade.ts';
import {stores} from './read.ts';
import type {Sample} from './http.ts';

export const seal=(v:unknown)=>hash('sha256',typeof v==='string'?v:JSON.stringify(v));
export const groups=['main','sparse'] as const;
type Group=typeof groups[number];
export function buckets(slot:number,store:string){
  assert.ok(stores.includes(store));
  const samples:Record<Group,Sample[]>={main:[],sparse:[]};
  const main:Example[]=[],sparse:Example[]=[];
  return {slot,store,seen:new Set<string>(),main,sparse,zero:0,ordinary:0,samples};
}
type Bucket=ReturnType<typeof buckets>;
export function include(bucket:Bucket,sku:string,raw:number[]){
  assert.equal(raw.length,56);assert.ok(!bucket.seen.has(sku));bucket.seen.add(sku);
  const {slot,store}=bucket;
  const c=screen(slot,store,sku,raw.slice(0,28));
  const k=c.type;
  if(k==='zero'||k==='ordinary'){bucket[k]++;return}
  const signal=weekly(c,raw.slice(28,42));
  const sample=bucket.samples[k];
  sample.push({sku,slot,store,signal,seen:raw.slice(0,42)});
  sample.sort((a,b)=>a.sku<b.sku?-1:a.sku>b.sku?1:0);
  if(sample.length>5)sample.pop();
  const outcome=postOutcome(c.B,raw.slice(42));
  bucket[k].push({signal,outcome});
}
export function finalize(b:Bucket,p:Parameter){
  const {slot,store,zero,ordinary}=b;
  const ordered=(rows:Example[])=>rows.toSorted((a,b)=>a.signal.sku<b.signal.sku?-1:1);
  const checked=b.seen.size;
  return {slot,shop:stores.indexOf(store),checked,zero,ordinary,
    main:score(b.main,p),sparse:score(b.sparse,p),digest:seal([slot,store,ordered(b.main),ordered(b.sparse)])};
}
type Block=ReturnType<typeof finalize>;
const count=(v:number)=>Number.isSafeInteger(v)&&v>=0;
function shape(o:object,keys:readonly string[]){assert.deepEqual(Object.keys(o).sort(),[...keys].sort())}
export function verifyCounts(v:Summary){
  shape(v,['population','methods','statuses','pairs']);
  const {population:p,methods:m,statuses:s,pairs}=v;
  shape(m,comparisons);shape(s,states);
  const keys=['n','both','total'] as const;
  for(const row of [p,...Object.values(m),...Object.values(s)]){
    shape(row,keys);assert.ok(keys.every(k=>count(row[k])&&row[k]<=p[k]));
    assert.ok(row.both<=row.total&&row.total<=row.n);
    assert.ok(row.n-row.both<=p.n-p.both&&row.n-row.total<=p.n-p.total);
  }
  assert.deepEqual(m.all,p);assert.equal(m.none.n,0);assert.deepEqual(m.steady,s.steady);
  for(const k of keys){
    assert.equal(states.reduce((total,state)=>total+s[state][k],0),p[k]);
    assert.equal(m.both[k],s.steady[k]+s.fragile[k]+s.limited[k]);
    assert.equal(m.latest[k],m.both[k]+s.later[k]);
    assert.ok(m.both[k]<=m.total[k]);
    for(const t of [m.pooled,m.weakest])assert.ok(t.n===m.steady.n&&t[k]<=m.both[k]);
  }
  shape(pairs,['weight','groups','steady','other','both','total']);
  assert.ok([pairs.groups,pairs.weight,pairs.steady,pairs.other].every(count));
  assert.ok(pairs.groups<=pairs.weight&&pairs.weight<=Math.min(pairs.steady,pairs.other));
  assert.ok(pairs.steady<=s.steady.n&&pairs.other<=s.fragile.n+s.limited.n);
  assert.ok(Number.isFinite(pairs.both)&&Math.abs(pairs.both)<=pairs.weight);
  assert.ok(Number.isFinite(pairs.total)&&Math.abs(pairs.total)<=pairs.weight);
}
export function pool(blocks:Block[],group:Group){
  const cells=blocks.map(row=>({shop:row.shop,slot:row.slot,data:row[group]}));
  const overall=summary(cells.map(c=>c.data));
  return {overall,both:formula(cells,'both'),total:formula(cells,'total')};
}
export function conclude(phase:Phase,blocks:Block[],grid:ReturnType<typeof gradeGrid>|null){
  const layout=phases(phase).flatMap(slot=>stores.map((_,shop)=>({slot,shop})));
  assert.equal(blocks.length,layout.length);
  for(const [i,r] of blocks.entries()){
    shape(r,['slot','shop','checked','zero','ordinary','main','sparse','digest']);
    assert.deepEqual({slot:r.slot,shop:r.shop},layout[i]);assert.match(r.digest,/^[0-9a-f]{64}$/);
    assert.equal(r.checked,3049);assert.ok(count(r.zero)&&count(r.ordinary));
    assert.equal(r.zero+r.ordinary+r.main.population.n+r.sparse.population.n,r.checked);
    for(const k of groups)verifyCounts(r[k]);
  }
  const main=pool(blocks,'main'),sparse=pool(blocks,'sparse');
  const zero=blocks.reduce((s,b)=>s+b.zero,0),ordinary=blocks.reduce((s,b)=>s+b.ordinary,0);
  if(phase==='development'){
    assert.ok(grid);
    const p=choose(grid),w=main.overall.methods.weighted;
    assert.equal(grid[0]!.positive,main.overall.population.both);
    assert.ok(grid.every(v=>v.selected<=main.overall.population.n));
    assert.ok(grid.some(v=>p.weight===v.weight&&p.threshold===v.threshold&&w.n===v.selected&&w.both===v.correct));
  }else assert.equal(grid,null);
  const {base,weakest,pooled}=main.both;
  return {checked:layout.length*3049,zero,ordinary,main,sparse,
    decision:phase==='confirmation'?gate(base,weakest,pooled):null};
}
