import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import type {Cause} from '../../src/domain/contracts.ts';
import {label} from '../inquiry/compare.ts';
import {type Tape} from './format.ts';
import {inspect} from '../source-sequence/codec.ts';

type Trial={selected:{body:string;cost:number}|null;blocked:boolean};

export function card(q:Tape,trial:Trial){
  const {selected,blocked}=trial;
  if(!selected)return {blocked};
  const {body,cost}=selected;
  const {points,ids}=inspect(q,body);
  const link=Object.fromEntries(ids.map(id=>[id,q.facts.find(f=>f.item.evidenceId===id)!.numbers]));
  return {body,cost,points,link};
}
export function model(q:Tape,tokenizer:string,reserved:number,options:[number,Record<string,Trial>][],demo:boolean){
  const topics=q.info.available.map(([key,pos,neg])=>({key,name:label[key as Cause],pos,neg}));
  // Private pages must never embed unselected alternatives.
  const choices=demo?Object.keys(options[0]![1]):['joint'];
  const views=Object.fromEntries(options.map(([n,result])=>[n,Object.fromEntries(
    choices.map(k=>[k,card(q,result[k]!)]))]));
  return {demo,question:q.info.question,synthetic:!!q.info.synthetic,topics,tokenizer,reserved,
    ...!demo&&{decision:q.info.decision},baseline:q.info.baseline,observed:q.info.observed,views};
}

export type Display=ReturnType<typeof model>;
export async function renderView(data:Display|{sources:Record<string,Display>}){
  const part=(extension:string)=>readFile(new URL('./review.'+extension,import.meta.url),'utf8');
  const [html,css,js]=await Promise.all(['html','css','js'].map(part));
  // Only the fixed reader can execute. Values and claims go through JSON and textContent.
  const nonce=hash('sha256',js,'base64');
  const payload=JSON.stringify(data).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026');
  return html.replace('%%CSS%%',()=>css).replace('%%JS%%',()=>js).replace('%%SHA256%%',()=>nonce)
    .replace('%%DATA%%',()=>payload);
}
