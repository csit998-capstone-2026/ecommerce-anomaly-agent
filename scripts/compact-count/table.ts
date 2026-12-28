import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ranks from 'js-tiktoken/ranks/cl100k_base';
import {localTokenizer} from '../../src/experiments/replay.ts';
import {shortPieces,byteCost,counters} from './counter.js';

export function explanations(src:string){
  const fixed=new Set<string>();
  const options=['销量','支付订单数'];
  for(const [,fragment] of src.matchAll(/['`]([\p{Script=Han}，。]+(?:\$\{referenceLabel\}[\p{Script=Han}，。]+)?)['`]/gu)){
    if(!fragment||options.includes(fragment))continue;
    for(const label of options)fixed.add(fragment.replace('${referenceLabel}',label));
  }
  return [...fixed].sort();
}
export async function compileTable(){
  const count=await localTokenizer();
  const segments=(s:string)=>[...s.matchAll(new RegExp(ranks.pat_str,'ug'))].map(m=>m[0]);
  for(let d=1;d<=3;d++)for(let i=0;i<10**d;i++){
    const v=String(i).padStart(d,'0');
    assert.deepEqual(segments(v),[v]);assert.equal(count(v),1);
  }
  const phrases=explanations(await readFile('src/algorithms/ranking.ts','utf8')).map(q=>{
    const header=q+' Evidence IDs:';
    for(const c of ' 0a-_:.'){
      const suffix=' '+c;
      assert.deepEqual(segments(header+suffix),[...segments(header),...segments(suffix)]);
    }
    return [q,count(q),count(header)] as const;
  });
  const costs=shortPieces().map(s=>{
    assert.deepEqual(segments(s),[s]);
    const n=count(s);assert.ok(n>=1&&n<=9);return n;
  }).join('');
  const table={version:'commerce-count-1',rows:phrases.length,phrases,costs};
  assert.ok(byteCost(JSON.stringify(table))<=16384);
  counters(table);
  return table;
}
