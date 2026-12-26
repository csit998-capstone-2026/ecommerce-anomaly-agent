import {writeFile} from 'node:fs/promises';
import {getEncoding} from 'js-tiktoken';
import {selectContext} from '../src/algorithms/context-budget.ts';
import {selectBalancedContext} from '../src/algorithms/context-selection-variant.ts';
import {casesForValidation, type Task} from './m2-balanced.ts';
import {sourceSnapshot} from './source-snapshot.ts';

export function checkSelection(task:Task,items:{id:string;text:string}[],count:(s:string)=>number) {
  const matched = task.key.filter(f => items.some(i => f.ids.includes(i.id) && i.text.includes(f.fact)));
  const cost = items.reduce((n,item)=>n+count(item.text),0);
  return {facts:matched.length,counter:matched.filter(f=>f.counter).length,overflow:Number(cost>task.budget),cost};
}

function measure(name:'cl100k_base'|'o200k_base') {
  const tokenizer = getEncoding(name);
  const cache = new Map<string,number>();
  const count=(s:string)=>{
    if(!cache.has(s)) cache.set(s,tokenizer.encode(s,[],[]).length);
    return cache.get(s)!;
  };
  const rows = [...casesForValidation()].map(task=>{
    const {id,chunks,budget,band,topic} = task;
    const standard = selectContext(chunks,budget,count);
    const balanced = selectBalancedContext(chunks,budget,count);
    return {id,topic,band,budget,required:task.key.length,counters:task.key.filter(item=>item.counter).length,
      standard:checkSelection(task,standard.items,count),balanced:checkSelection(task,balanced.items,count)};
  });
  const summarize=(subset:typeof rows)=>{
    const arm=(key:'standard'|'balanced')=>({
      facts:subset.reduce((n,s)=>n+s[key].facts,0),counter:subset.reduce((n,s)=>n+s[key].counter,0),
      overflow:subset.reduce((n,s)=>n+s[key].overflow,0),
    });
    return {conditions:subset.length,required:subset.reduce((n,s)=>n+s.required,0),
      counters:subset.reduce((n,s)=>n+s.counters,0),standard:arm('standard'),balanced:arm('balanced')};
  };
  const tight = rows.filter(r=>r.band<2);
  return {all:summarize(rows),tight:summarize(tight),tightByTopic:
    Object.fromEntries([...new Set(tight.map(t=>t.topic))].map(t=>[t,summarize(tight.filter(r=>r.topic===t))])), rows};
}

if(import.meta.main){
  const result = { source:await sourceSnapshot(),synthetic:true,sharedCases:'m2-balanced evaluation',
    tokenizer:'js-tiktoken 1.0.21',cl100k_base:measure('cl100k_base'),o200k_base:measure('o200k_base') };
  await writeFile(new URL('results/token-crosscheck.json',import.meta.url),JSON.stringify(result,null,2)+'\n');
  for(const k of ['cl100k_base','o200k_base'] as const){
    const {all,tight}=result[k];
    console.log(k, {all,tight});
    if(all.standard.overflow+all.balanced.overflow)process.exitCode=1;
  }
}
