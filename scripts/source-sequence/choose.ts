import assert from 'node:assert/strict';
import {layouts,render,type Tape,type Unit} from '../value-prompt/format.ts';
import {coverage,type Counter} from '../value-prompt/select.ts';
import {rewrite} from './codec.ts';

export const formats=[...layouts,'daily','cycle'] as const;
export const policies=['old','daily','cycle'] as const;
type Format=typeof formats[number];
export type Candidate={
  layout:Format;body:string;cost:number;mask:number;rows:number;ids:string[];
};
type Row=Candidate&ReturnType<typeof coverage>&{quality:number;key:string;index:number};

function order(a:Row,b:Row){
  return b.topics-a.topics||b.paired-a.paired||b.against-a.against||b.quality-a.quality||a.cost-b.cost||
    (a.key<b.key?-1:a.key>b.key?1:a.index-b.index);
}
const integer=(v:number,min:number,max:number)=>Number.isSafeInteger(v)&&v>=min&&v<=max;

export function plan(q:Tape,count:Counter){
  assert.ok(q.points.length<=2048&&q.facts.length<=32);
  const options:Row[]=[];
  const groups=Array.from({length:4},(_,i)=>q.facts.filter(f=>f.slot===i));
  assert.ok(groups.flat().length===q.facts.length);
  assert.ok(groups.reduce((n,g)=>n*(g.length+1),1)<=1024,'Too many candidate combinations');
  let sum=0;
  function visit(index:number,picked:Unit[]){
    if(index<groups.length){
      visit(index+1,picked);
      for(const f of groups[index]!)visit(index+1,[...picked,f]);
      return;
    }
    if(!picked.length)return;
    const items=q.facts.filter(f=>picked.includes(f));
    const ids=items.map(f=>f.item.evidenceId);
    const mask=items.reduce((n,f)=>n|1<<f.slot,0);
    const meta={ids,key:ids.join('\0'),mask,...coverage(mask),
      quality:items.reduce((n,f)=>n+f.quality,0),rows:new Set(items.flatMap(f=>f.numbers)).size};
    const shared=render(q,items,'runs');
    for(const [position,layout] of formats.entries()){
      const body=layout==='runs'?shared:layout==='daily'||layout==='cycle'?
        rewrite(shared,layout):render(q,items,layout);
      sum+=Buffer.byteLength(body);
      if(sum>48*1024*1024)throw Error('Local byte limit exceeded');
      const cost=count(body);
      assert.ok(integer(cost,1,0x7fffffff));
      options.push({...meta,index:position,layout,body,cost});
    }
  }
  visit(0,[]);
  options.sort(order);
  return (limit:number,reserved:number)=>{
    assert.ok(integer(limit,1,65536)&&integer(reserved,0,limit));
    const first=(index:number):Candidate|null=>{
      const row=options.find(o=>o.index<=index&&o.cost<=limit-reserved);
      if(!row)return null;
      const {layout,body,cost,mask,rows,ids}=row;
      return {layout,body,cost,mask,rows,ids:[...ids]};
    };
    return {old:first(2),daily:first(3),cycle:first(4)};
  };
}
export type Answer=ReturnType<ReturnType<typeof plan>>;
