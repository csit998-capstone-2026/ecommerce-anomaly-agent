import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import type {Cause} from '../../src/domain/contracts.ts';
import {label} from '../inquiry/compare.ts';
import {type Tape} from './format.ts';
import {auditText} from './read.ts';
import {methods,type Method,type Comparison} from './select.ts';

export function card(q:Tape,trial:Comparison[Method]){
  const {selected,blocked}=trial;
  if(!selected)return {blocked};
  const {body,cost}=selected;
  const {points,ids}=auditText(q,body);
  const link=Object.fromEntries(ids.map(id=>[id,q.facts.find(f=>f.item.evidenceId===id)!.numbers]));
  return {body,cost,points,link};
}
export function model(q:Tape,tokenizer:string,reserved:number,options:[number,Comparison][],demo:boolean){
  const topics=q.info.available.map(([key,pos,neg])=>({key,name:label[key as Cause],pos,neg}));
  const choices=demo?methods:['joint'] as const;
  const views=Object.fromEntries(options.map(([n,result])=>[n,Object.fromEntries(
    choices.map(k=>[k,card(q,result[k])]))]));
  return {demo,question:q.info.question,synthetic:!!q.info.synthetic,topics,tokenizer,reserved,
    ...!demo&&{decision:q.info.decision},baseline:q.info.baseline,observed:q.info.observed,views};
}

export async function renderView(data:ReturnType<typeof model>){
  const part=(extension:string)=>readFile(new URL('./review.'+extension,import.meta.url),'utf8');
  const [html,css,js]=await Promise.all(['html','css','js'].map(part));
  // Only the fixed reader can execute. Values and claims go through JSON and textContent.
  const nonce=hash('sha256',js,'base64');
  const payload=JSON.stringify(data).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026');
  return html.replace('%%CSS%%',()=>css).replace('%%JS%%',()=>js).replace('%%SHA256%%',()=>nonce)
    .replace('%%DATA%%',()=>payload);
}
