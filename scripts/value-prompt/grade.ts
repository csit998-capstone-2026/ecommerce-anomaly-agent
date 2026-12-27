import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {interval} from '../inquiry/score.ts';
import {layouts,type Tape} from './format.ts';
import {methods,type Method,type Comparison,type Counter} from './select.ts';
import {auditText} from './read.ts';

export const limits=[256,512,768,1024,1536,2048] as const;
export const reserve=192;
type Cell=[number,number,number,number]; // layout, occupied sides, measured text tokens, distinct rows
export type Card={available:number;keys:Cell[];grid:number[][];digest:string};
const maskOf=(slots:number[])=>slots.reduce((m,i)=>m|1<<i,0);
export const eligible=(mask:number)=>Boolean(mask&3)&&Boolean(mask&12);
const inRange=(n:number,low:number,high:number)=>Number.isSafeInteger(n)&&low<=n&&n<=high;
function each<T>(mapper:(key:Method,i:number)=>T){
  return Object.fromEntries(methods.map((k,i)=>[k,mapper(k,i)])) as Record<Method,T>;
}

// Zero means no qualifying packet. -1 is an estimated fit rejected by final metering.
// All positive IDs are 1-based into this one report, question and vocabulary.
export function score(q:Tape,table:Comparison[],count:Counter):Card{
  const digest=createHash('sha256');
  const seen=new Map<string,number>();
  const available=maskOf(q.facts.map(f=>f.slot));
  const keys:Cell[]=[];
  const grid=table.map((comparison,j)=>methods.map(k=>{
    const {blocked,selected:v}=comparison[k];
    if(!v)return blocked?-1:0;
    assert.ok(!blocked&&v.cost+reserve<=limits[j]!);
    if(!seen.has(v.body)){
      const result=auditText(q,v.body);
      const layout=layouts.indexOf(JSON.parse(v.body).layout);
      const measured=count(v.body);
      const mask=maskOf(result.slots);
      seen.set(v.body,keys.push([layout,mask,measured,result.points.length]));
      digest.update(JSON.stringify([result.ids,v.body])+'\n');
    }
    const index=seen.get(v.body)!;
    const [layout,mask,tokens,rows]=keys[index-1]!;
    assert.equal(v.layout,layouts[layout]);assert.equal(v.mask,mask);
    assert.equal(v.cost,tokens);assert.equal(v.rows,rows);
    assert.deepEqual(v.ids,JSON.parse(v.body).facts.map((x:any)=>x.id));
    return index;
  }));
  const card={available,keys,grid,digest:digest.digest('hex')};
  entries(card,0);
  return card;
}

export function entries(card:Card,index:number){
  const {available,keys,grid,digest}=card;
  assert.ok(inRange(index,0,limits.length-1)&&inRange(available,0,15)&&/^[0-9a-f]{64}$/.test(digest));
  assert.ok(grid.length===limits.length&&keys.length<=limits.length*methods.length);
  for(const key of keys){
    const [layout,mask,tokens,rows]=key;
    assert.ok(key.length===4&&inRange(layout,0,2)&&inRange(mask,1,15)&&(mask&available)===mask&&
      inRange(tokens,1,2048-reserve)&&inRange(rows,1,2048));
  }
  const seen=new Set<number>();
  for(const [i,line] of grid.entries()){
    assert.equal(line.length,methods.length);
    for(const [j,n] of line.entries()){
      const name=methods[j]!;
      assert.ok(inRange(n,-1,keys.length));
      if(n===-1)assert.ok(name==='explanation'||name==='separate');
      if(n<=0)continue;
      const [layout,,tokens]=keys[n-1]!;
      assert.ok(tokens+reserve<=limits[i]!);
      if(j<3)assert.equal(j,layout);
      if(j===3||j===4)assert.equal(layout,0);
      seen.add(n);
    }
  }
  assert.deepEqual([...seen],keys.map((_,i)=>i+1));
  return grid[index]!;
}

function usage(){
  return {published:0,blocked:0,empty:0,both:0,complete:0,against:0,rows:0,tokens:0,runs:0,copies:0,literal:0};
}
const selected=(c:Card,index:number,k:number)=>c.keys[c.grid[index]![k]!-1];
function complete(c:Card,index:number,k:number){
  return +(eligible(c.available)&&selected(c,index,k)?.[1]===c.available);
}
export function aggregate(cards:Card[],index:number){
  const total=each(()=>usage());
  for(const card of cards){
    const ids=card.grid[index]!;
    for(const [k,name] of methods.entries()){
      const s=total[name],cell=selected(card,index,k);
      if(!cell){if(ids[k]===-1)s.blocked++;else s.empty++;continue}
      const [layout,mask,tokens,rows]=cell;
      s.published++;s.rows+=rows;s.tokens+=tokens;
      s.both+=+eligible(mask);s.complete+=complete(card,index,k);
      if(mask&2)s.against++;if(mask&8)s.against++;
      if(layout===0)s.runs++;else if(layout===1)s.copies++;else s.literal++;
    }
  }
  return {n:cards.length,available:cards.filter(x=>eligible(x.available)).length,methods:total};
}
function sign(values:number[]){
  return {win:values.filter(x=>x>0).length,tie:values.filter(x=>x===0).length,loss:values.filter(x=>x<0).length};
}
export function paired(products:Card[][],index:number){
  const per=products[0]!.length;
  assert.ok(per>0&&products.every(part=>part.length===per));
  const j=methods.indexOf('joint');
  return each((_,k)=>{
    const rows=products.map(group=>group.map(c=>complete(c,index,j)-complete(c,index,k)));
    const changes=rows.map(group=>group.reduce((a,b)=>a+b,0));
    return {...sign(rows.flat()),groups:sign(changes),interval:interval(changes,per)};
  });
}
type Counts=ReturnType<typeof aggregate>;
export function gate(primary:Counts,six:Counts){
  const keys=['runs','copies','separate','greedy'] as const;
  return keys.every(k=>primary.methods.joint.complete>primary.methods[k].complete&&
    six.methods.joint.both>=six.methods[k].both&&six.methods.joint.against>=six.methods[k].against)?'consider':'optional';
}
