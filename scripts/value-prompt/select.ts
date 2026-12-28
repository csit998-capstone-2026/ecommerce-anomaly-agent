import assert from 'node:assert/strict';
import {layouts,render,type Layout,type Tape,type Unit} from './format.ts';

export const methods=[...layouts,'explanation','separate','greedy','joint'] as const;
export type Method=typeof methods[number];
export type Counter=(text:string)=>number;
export function coverage(mask:number){
  return {topics:+!!(mask&3)+ +!!(mask&12),paired:+((mask&3)===3)+ +((mask&12)===12),
    against:+!!(mask&2)+ +!!(mask&8)};
}
type Option=ReturnType<typeof coverage>&{
  layout:Layout;body:string;cost:number;ids:string[];mask:number;quality:number;rows:number;tie:string;
};
type Trial={selected:Option|null;blocked:boolean};
export type Comparison=Record<Method,Trial>;
function compare(a:Option,b:Option){
  return b.topics-a.topics||b.paired-a.paired||b.against-a.against||b.quality-a.quality||a.cost-b.cost||
    (a.tie===b.tie?layouts.indexOf(a.layout)-layouts.indexOf(b.layout):a.tie<b.tie?-1:1);
}

function candidates(q:Tape){
  const groups=Array.from({length:4},(_,i)=>q.facts.filter(f=>f.slot===i));
  assert.ok(groups.reduce((n,g)=>n*(1+g.length),1)<=1024,'Too many combinations');
  const sets:Unit[][]=[[]];
  for(const group of groups){
    const prior=sets.slice();
    for(const f of group)for(const values of prior)sets.push([...values,f]);
  }
  return sets.slice(1).map(group=>group.sort((a,b)=>q.facts.indexOf(a)-q.facts.indexOf(b)));
}

function step(choices:Option[],budget:number){
  let current:Option|null=null;
  for(let i=1;i<=4;i++){
    const previous:string[]=current?.ids??[];
    const next:Option|undefined=choices.find(o=>o.ids.length===i&&o.cost<=budget&&previous.every(id=>o.ids.includes(id)));
    if(!next)break;
    current=next;
  }
  return current;
}
const safe=(value:number,min:number,max:number)=>Number.isSafeInteger(value)&&value>=min&&value<=max;

// Price the complete JSON for every allowed set. Token lengths of neighbouring text do not have to add up.
export function prepare(q:Tape,count:Counter){
  const sets=candidates(q);
  let bytes=0;
  function measure(s:string){
    bytes+=Buffer.byteLength(s);
    if(bytes>48*1024*1024)throw Error('Too much material for local review');
    const cost=count(s);
    assert.ok(safe(cost,1,0x7fffffff),'Invalid token count');
    return cost;
  }
  const template=measure(render(q,[],'runs'));
  const explanations=new Map(q.facts.map(f=>[f.item.evidenceId,measure(f.item.explanation)]));
  const choices:Option[]=[],single=new Map<string,number>();
  for(const group of sets){
    const ids=group.map(f=>f.item.evidenceId);
    const mask=group.reduce((n,f)=>n|1<<f.slot,0);
    const quality=group.reduce((n,f)=>n+f.quality,0);
    const rows=new Set(group.flatMap(f=>f.numbers)).size;
    const common={...coverage(mask),ids,mask,quality,rows,tie:ids.join('\0')};
    for(const layout of layouts){
      const body=render(q,group,layout),cost=measure(body);
      choices.push({...common,layout,body,cost});
      if(layout==='runs'&&group.length===1)single.set(ids[0]!,cost-template);
    }
  }
  choices.sort(compare);
  const shared=choices.filter(o=>o.layout==='runs');
  const stepOrder=choices.slice().sort((a,b)=>b.topics-a.topics||a.cost-b.cost||b.against-a.against||
    b.quality-a.quality||compare(a,b));
  const approximate=(costs:Map<string,number>)=>shared.map(selected=>({selected,
    estimate:selected.ids.reduce((n,id)=>n+costs.get(id)!,template)}));
  const separate=approximate(single),explanation=approximate(explanations);
  return (limit:number,reserved:number):Comparison=>{
    assert.ok(safe(limit,1,65536)&&safe(reserved,0,limit),'Invalid total or reply allowance');
    const budget=limit-reserved;
    function check(o:Option|null|undefined):Trial{
      if(o&&o.cost>budget)return {selected:null,blocked:true};
      return {selected:o??null,blocked:false};
    }
    const exact=(layout?:Layout)=>check(choices.find(o=>o.cost<=budget&&(!layout||layout===o.layout)));
    return {runs:exact('runs'),copies:exact('copies'),rows:exact('rows'),
      explanation:check(explanation.find(o=>o.estimate<=budget)?.selected),
      separate:check(separate.find(o=>o.estimate<=budget)?.selected),
      greedy:check(step(stepOrder,budget)),joint:exact()};
  };
}
