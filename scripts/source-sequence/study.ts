import assert from 'node:assert/strict';
import {createHash,hash} from 'node:crypto';
import type {BusinessDataset} from '../../src/data/json-tools.ts';
import {createSnapshotReadTools} from '../../src/data/snapshot-tools.ts';
import {acceptBusinessInput} from '../../src/runtime/intake.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import {sameSnapshot} from '../../src/runtime/publication.ts';
import {diagnoseWithTools} from '../../src/agent/diagnose.ts';
import {questions} from '../inquiry/compare.ts';
import {interval} from '../inquiry/score.ts';
import {methods,coverage,type Counter} from '../value-prompt/select.ts';
import {eligible,limits as priorLimits,reserve,type Card} from '../value-prompt/grade.ts';
import {valueSource,type Tape} from '../value-prompt/format.ts';
import {plan,policies,formats} from './choose.ts';
import {inspect} from './codec.ts';

export const sourceVersions=['original','alternate','weekday','switch','irregular'] as const;
export const limits=[768,1024,1536] as const;
type Source=typeof sourceVersions[number];
type Row={product:number;layer:'recovery'|'comparison';style:Source};
type Policy=typeof policies[number];
type Cell=[number,number,number,number];
export type Grid={available:number;keys:Cell[];grid:number[][];digest:string};
type Reference={version:string;decision:string;reads:number;cl:Card[]};
const index=(n:number)=>Array.from({length:n},(_,i)=>i);
export function inputs():Row[]{
  return [...index(24).map(i=>({product:i+3,layer:'recovery' as const,style:'alternate' as const})),
    ...sourceVersions.flatMap(style=>index(69).map(i=>({product:i+27,layer:'comparison' as const,style})))];
}

export function rotate(input:BusinessDataset,product:number,style:Source){
  const result=structuredClone(input);
  if(style==='original')return result;
  for(const row of result.observations){
    const t=Date.parse(row.observedDate),weekday=new Date(t).getUTCDay();
    let suffix:string;
    if(style==='alternate')suffix=(t/86400000)%2?'a':'b';
    else if(style==='weekday')suffix=weekday===0||weekday===6?'weekend':'weekday';
    else if(style==='switch')suffix=row.observedDate<input.diagnosisCase.anomalyWindow.start?'before':'after';
    else{
      assert.equal(style,'irregular');
      suffix=String(hash('sha256',product+'/'+row.metric+'/'+row.observedDate,'buffer')[0]!%4);
    }
    row.source+='-'+suffix;
  }
  return result;
}
const digest=(v:unknown)=>hash('sha256',JSON.stringify(v));
function sample(q:Tape,count:Counter):Grid{
  const choose=plan(q,count);
  const transcript=createHash('sha256');
  const ids=new Map<string,number>();
  const keys:Cell[]=[];
  const grid=limits.map(limit=>{
    const all=choose(limit,reserve);
    return policies.map(mode=>{
      const chosen=all[mode];if(!chosen)return 0;
      const {body,mask,rows,cost,layout}=chosen;
      if(!ids.has(body)){
        const result=inspect(q,body);
        assert.deepEqual(result.ids,chosen.ids);
        assert.equal(result.points.length,rows);assert.equal(count(body),cost);
        assert.equal(mask,result.slots.reduce((m,s)=>m|1<<s,0));
        assert.equal(JSON.parse(body).layout,layout);
        transcript.update(JSON.stringify([result.ids,body])+'\n');
        ids.set(body,keys.push([formats.indexOf(layout),mask,cost,rows]));
      }
      return ids.get(body)!;
    });
  });
  return {available:q.facts.reduce((m,f)=>m|1<<f.slot,0),keys,grid,digest:transcript.digest('hex')};
}

export async function compare(raw:BusinessDataset,count:Counter){
  const version=versionOf(raw);
  const d=acceptBusinessInput(raw);
  const r=await diagnoseWithTools(d.diagnosisCase,createSnapshotReadTools(d,version),
    {synthetic:d.synthetic,provenance:d.provenance,contextTokenCounter:count});
  assert.ok(sameSnapshot(d,r,count));assert.equal(r.contextBudgetTokens,1024);
  const before=digest(r),select=valueSource(r);
  const cards=questions.map((_,i)=>sample(select(i),count));
  assert.equal(before,digest(r));assert.equal(version,versionOf(raw));
  const decision=digest([r.verification,r.ranking,r.evidence,r.queriedMetrics,r.salesSummary,r.context]);
  return {version,decision,reads:r.queriedMetrics.length,cards};
}
export type RecordRow=Awaited<ReturnType<typeof compare>>;
const cell=(q:Grid,i:number,k:number)=>q.keys[q.grid[i]![k]!-1];
const full=(v:Grid,i:number,k:number)=>+(eligible(v.available)&&cell(v,i,k)?.[1]===v.available);
const matches=(v:number,min:number,max:number)=>Number.isSafeInteger(v)&&v>=min&&v<=max;

export function validate(row:RecordRow,input:BusinessDataset,prior:Reference,compareOld:boolean){
  assert.equal(row.version,versionOf(input));
  if(compareOld)assert.equal(row.version,prior.version);
  assert.equal(row.decision,prior.decision);assert.equal(row.reads,prior.reads);
  assert.equal(row.cards.length,questions.length);
  for(const [i,q] of row.cards.entries()){
    const old=prior.cl[i]!;
    assert.equal(q.available,old.available);
    assert.match(q.digest,/^[a-f0-9]{64}$/);assert.equal(q.grid.length,limits.length);
    assert.ok(q.keys.length<=limits.length*3);
    for(const tuple of q.keys){
      const [layout,bits,tokens,lines]=tuple;
      assert.equal(tuple.length,4);
      assert.ok(matches(layout,0,4)&&matches(bits,1,15)&&(bits&q.available)===bits);
      assert.ok(matches(tokens,1,1536-reserve)&&matches(lines,1,2048));
    }
    const used=new Set<number>();
    for(const [j,limit] of limits.entries()){
      const line=q.grid[j]!;
      assert.equal(line.length,3);
      for(const [k,key] of line.entries()){
        assert.ok(matches(key,0,q.keys.length));
        const cur=cell(q,j,k);
        if(cur){assert.ok(cur[0]<=2+k&&cur[2]+reserve<=limit);used.add(key)}
        for(const [b,m] of [[j-1,k],[j,k-1]] as const){
          if(b<0||m<0)continue;
          const prev=cell(q,b,m);
          if(!prev)continue;
          assert.ok(cur&&coverage(cur[1]).topics>=coverage(prev[1]).topics);
          assert.ok(full(q,j,k)>=full(q,b,m),'Lost complete coverage');
        }
        if(compareOld&&k===0){
          const id=old.grid[priorLimits.indexOf(limit)]![methods.indexOf('joint')]!;
          assert.deepEqual(cur,old.keys[id-1]);
        }
      }
    }
    assert.deepEqual([...used],q.keys.map((_,k)=>k+1));
  }
}

export function panel(products:Grid[][],i:number){
  const per=products[0]!.length;
  assert.ok(per>0&&products.every(g=>g.length===per));
  const cards=products.flat();
  const quantify=(k:number)=>{
    const total={published:0,both:0,complete:0,against:0,tokens:0,lines:0,layouts:formats.map(()=>0)};
    for(const q of cards){
      const v=cell(q,i,k);
      if(!v)continue;
      total.published++;total.both+=+eligible(v[1]);total.complete+=full(q,i,k);
      total.against+=coverage(v[1]).against;total.tokens+=v[2];total.lines+=v[3];total.layouts[v[0]]!++;
    }
    return total;
  };
  const comparison=(k:number)=>{
    const wins=products.map(g=>g.map(q=>full(q,i,2)-full(q,i,k)));
    const changes=wins.map(g=>g.reduce((s,n)=>s+n,0));
    return {win:wins.flat().filter(n=>n>0).length,loss:wins.flat().filter(n=>n<0).length,
      groupsUp:changes.filter(n=>n>0).length,groupsDown:changes.filter(n=>n<0).length,
      interval:interval(changes,per)};
  };
  const measured=policies.map((p,k)=>[p,quantify(k)]);
  return {n:cards.length,groups:products.length,available:cards.filter(q=>eligible(q.available)).length,
    methods:Object.fromEntries(measured) as Record<Policy,ReturnType<typeof quantify>>,
    compared:{old:comparison(0),daily:comparison(1)}};
}
