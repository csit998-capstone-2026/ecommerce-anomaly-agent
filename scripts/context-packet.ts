import assert from 'node:assert/strict';
import type {DiagnosisReport} from '../src/agent/diagnose.ts';
import type {Evidence,Observation} from '../src/domain/contracts.ts';
import {parseUniqueJson} from '../src/runtime/input-format.ts';

export const styles=['raw','ordinal','range','mixed','pointer'] as const;
export type Style=typeof styles[number];
export type Counter=(s:string)=>number;
type Fact={item:Evidence;numbers:number[];role:number;quality:number};
type Book=ReturnType<typeof packetBook>;
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
const valid=(n:number)=>Number.isSafeInteger(n)&&n>0;
function cost(s:string,count:Counter){
  const n=count(s);
  assert.ok(valid(n),'Invalid token count');
  return n;
}

/** Canonical set encoding. Ranges are inclusive and never join over a gap. */
export function compact(numbers:number[]){
  assert.ok(numbers.length);
  const out:string[]=[];
  for(let i=0;i<numbers.length;){
    const start=numbers[i]!;
    assert.ok(valid(start)&&(!i||start>numbers[i-1]!));
    while(i+1<numbers.length&&valid(numbers[i+1]!)&&numbers[i+1]===numbers[i]!+1)i++;
    out.push(start===numbers[i]?String(start):start+'-'+numbers[i]);
    i++;
  }
  return out.join(',');
}

export function expand(encoded:string,limit:number){
  assert.ok(valid(limit)&&typeof encoded==='string'&&encoded.length>0);
  const numbers:number[]=[];
  for(const piece of encoded.split(',')){
    assert.match(piece,/^[1-9]\d*(?:-[1-9]\d*)?$/);
    const [a,b]=piece.split('-').map(Number),start=a!,end=b??start;
    assert.ok(valid(start)&&valid(end)&&(b===undefined||end>start));
    assert.ok(start>(numbers.at(-1)??0)&&end<=limit);
    for(let i=start;i<=end;i++)numbers.push(i);
  }
  assert.equal(compact(numbers),encoded);
  return numbers;
}

const order=(a:Observation,b:Observation)=>cmp(a.metric,b.metric)||cmp(a.observedDate,b.observedDate)||cmp(a.source,b.source);
export function packetBook(report:Pick<DiagnosisReport,'diagnosisCase'|'observations'|'evidence'|'ranking'|'verification'>){
  const {caseId,storeId,skuId}=report.diagnosisCase;
  assert.ok(caseId&&storeId&&skuId);
  const rows=report.observations.toSorted(order);
  const index=new Map<string,number>();
  for(const [i,r] of rows.entries()){
    assert.ok([r.observationId,r.metric,r.observedDate,r.source].every(v=>typeof v==='string'&&v.trim()));
    assert.ok(r.caseId===caseId&&r.storeId===storeId&&r.skuId===skuId);
    assert.ok(!index.has(r.observationId)&&(!i||order(r,rows[i-1]!)!==0),'Ambiguous row');
    index.set(r.observationId,i+1);
  }
  const ids=new Set<string>();
  const lead=report.ranking[0]?.cause,later=report.verification.laterCause;
  const facts:Fact[]=report.evidence.toSorted((a,b)=>cmp(a.evidenceId,b.evidenceId)).map(item=>{
    assert.ok(item.caseId===caseId&&item.evidenceId?.trim()&&!ids.has(item.evidenceId));
    ids.add(item.evidenceId);
    assert.ok(item.explanation?.trim()&&['supports','contradicts'].includes(item.polarity));
    assert.ok(item.observationIds.length&&new Set(item.observationIds).size===item.observationIds.length);
    const numbers=item.observationIds.map(key=>{
      const position=index.get(key);
      assert.ok(position,'Citation not found in this report');
      return position;
    }).sort((a,b)=>a-b);
    const role=item.polarity==='supports'?(item.cause===lead?8:0)|(item.cause===later?1:0):4|(item.cause===lead?2:0);
    const q=item.strength*item.quality*item.temporalMatch;
    assert.ok(Number.isFinite(q)&&q>=0&&q<=1);
    return {item,numbers,role,quality:Math.round(q*10000)};
  });
  return {facts,rows};
}

const task='复核候选原因，说明支持与反对证据，引用证据编号。';
const hints:Record<Style,string>={
  raw:'原始观测编号',ordinal:'本报告行号',range:'本报告行号，区间含两端',
  mixed:'本报告行号，区间含两端',pointer:'仅证据编号',
};
function idsOf(book:Book,numbers:number[]){
  return numbers.map(index=>book.rows[index-1]!.observationId);
}
function reference(book:Book,style:Style,f:Fact,count:Counter){
  const ns=f.numbers;
  if(style==='pointer')return undefined;
  if(style==='raw')return idsOf(book,ns);
  if(style==='ordinal')return ns;
  const spans=compact(ns);
  if(style==='range')return spans;
  return cost(JSON.stringify(spans),count)<cost(JSON.stringify(ns),count)?spans:ns;
}
function entry(book:Book,style:Style,f:Fact,count:Counter){
  const e=f.item;
  return {id:e.evidenceId,cause:e.cause,side:e.polarity,text:e.explanation,rows:reference(book,style,f,count)};
}
function serialize(style:Style,facts:unknown[]){
  return JSON.stringify({task,style,references:hints[style],facts});
}
export function renderPacket(book:Book,style:Style,facts:Fact[],count:Counter){
  assert.ok(styles.includes(style));
  return serialize(style,facts.map(f=>entry(book,style,f,count)));
}

/** Decode against this same scope. Never trust model-supplied IDs or expand unbounded integers. */
export function readPacket(book:Book,body:string){
  const json=parseUniqueJson(body),style=json.style as Style;
  assert.ok(styles.includes(style)&&json.task===task&&json.references===hints[style]);
  assert.ok(Array.isArray(json.facts)&&json.facts.length<=book.facts.length);
  const out:{evidenceId:string;observationIds:string[]}[]=[];
  let last=-1;
  for(const raw of json.facts){
    const which=book.facts.findIndex(f=>f.item.evidenceId===raw.id);
    assert.ok(which>last);
    last=which;
    const fact=book.facts[which]!,e=fact.item;
    const fields={id:e.evidenceId,cause:e.cause,side:e.polarity,text:e.explanation};
    const ref=raw.rows;
    const expected=idsOf(book,fact.numbers);
    if(style==='pointer'){
      assert.deepEqual(raw,fields);
      out.push({evidenceId:raw.id,observationIds:[]});
      continue;
    }
    assert.deepEqual(raw,{...fields,rows:ref});
    if(style==='raw')assert.deepEqual(ref,expected);
    else{
      if(style==='ordinal')assert.ok(Array.isArray(ref));
      if(style==='range')assert.equal(typeof ref,'string');
      assert.deepEqual(Array.isArray(ref)?ref:expand(ref,book.rows.length),fact.numbers);
    }
    out.push({evidenceId:raw.id,observationIds:expected});
  }
  assert.equal(body,serialize(style,json.facts));
  return out;
}

/** Include the actual mapping cost when the reader does not already have the report. */
export function standaloneBody(book:Book,body:string){
  const packet=JSON.parse(body);
  const facts=readPacket(book,body);
  if(packet.style==='raw')return body;
  assert.notEqual(packet.style,'pointer');
  const used=new Set(facts.flatMap(f=>f.observationIds));
  const dictionary=book.rows.flatMap((r,i)=>used.has(r.observationId)?[[i+1,r.observationId]]:[]);
  return JSON.stringify({...packet,dictionary});
}

type Picked={body:string;tokens:number;items:number;lead:boolean;counter:boolean;both:boolean;direct:boolean;
  later:boolean;exact:boolean;mask:number;quality:number;order:number[]};
function better(a:Picked,b:Picked|null){
  if(!b)return true;
  const improvement=a.mask-b.mask||a.items-b.items||a.quality-b.quality||b.tokens-a.tokens;
  if(improvement)return improvement>0;
  for(let i=0;i<a.order.length;i++)if(a.order[i]!==b.order[i])return a.order[i]!<b.order[i]!;
  return false;
}

/** Exact small-instance search accounts for the whole serialized string including separators. */
export function selectPacket(book:Book,style:Style,budgets:readonly number[],count:Counter){
  assert.ok(styles.includes(style)&&budgets.length&&budgets.every(v=>Number.isSafeInteger(v)&&v>=0));
  const rendered=book.facts.map(f=>entry(book,style,f,count));
  const n=rendered.length,exact=n<=10;
  function score(order:number[]):Picked{
    let mask=0,quality=0;
    for(const k of order){mask|=book.facts[k]!.role;quality+=book.facts[k]!.quality;}
    const body=serialize(style,order.map(k=>rendered[k]));
    const tokens=cost(body,count);
    const lead=!!(mask&8),counter=!!(mask&4);
    return {body,tokens,items:order.length,lead,counter,direct:!!(mask&2),later:!!(mask&1),both:lead&&counter,
      exact,mask,quality,order};
  }
  const best:(Picked|null)[]=budgets.map(()=>null);
  if(!n)return best;
  const indices=Array.from({length:n},(_,i)=>i);
  const whole=score(indices);
  for(const [i,b] of budgets.entries())if(whole.tokens<=b)best[i]=whole;
  if(best.every(Boolean))return best;
  if(exact){
    for(let bits=1;bits<(1<<n)-1;bits++){
      const choice=score(indices.filter(k=>bits&(1<<k)));
      for(const [i,b] of budgets.entries()){
        if(choice.tokens<=b&&better(choice,best[i]!))best[i]=choice;
      }
    }
  }else{
    for(const [i,b] of budgets.entries()){
      if(best[i])continue;
      let selected:number[]=[];
      for(;;){
        let next:Picked|null=null;
        for(const k of indices)if(!selected.includes(k)){
          const trial=score([...selected,k].sort((a,b)=>a-b));
          if(trial.tokens<=b&&better(trial,next))next=trial;
        }
        if(!next)break;
        best[i]=next;
        selected=next.order;
      }
    }
  }
  return best;
}
