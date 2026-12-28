import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ranks from 'js-tiktoken/ranks/cl100k_base';
import {localTokenizer} from '../src/experiments/replay.ts';
import {shortPieces,counters,splitIdentifier,byteCost} from '../scripts/compact-count/counter.js';
import {compileTable,explanations} from '../scripts/compact-count/table.ts';

const exact=await localTokenizer();
const table=await compileTable();
const methods=counters(table);
const ref=(s:string)=>[...s.matchAll(new RegExp(ranks.pat_str,'gu'))].map(x=>x[0]);
const stem='异常期商品价格上涨';
const full=(id:string)=>stem+' Evidence IDs: '+id;
test('L39/L40: all portable phrases, decimal groups and cached short pieces agree with the pinned tokenizer',async()=>{
  const items=explanations(await readFile('src/algorithms/ranking.ts','utf8'));
  assert.equal(new Set(items).size,items.length);
  assert.ok(items.length>25&&items.includes(stem)&&items.includes('流量下降晚于销量开始下降')&&items.includes('流量下降晚于支付订单数开始下降'));
  assert.equal(table.phrases.length,items.length);
  assert.deepEqual(table,await compileTable());assert.ok(byteCost(JSON.stringify(table))<=16384);
  for(const [q,n,p] of table.phrases){
    assert.ok(items.includes(q));assert.equal(methods.compact(q),n);
    assert.equal(exact(q),n);
    const title=q+' Evidence IDs:';
    assert.equal(p,exact(title));
    for(const id of [' 1',' :-:-',' 0abc',' xyz',' .x:a',' -XYZ',' 01234, ff, ZZ']){
      assert.deepEqual(ref(title+id),[...ref(title),...ref(id)]);
      assert.ok(methods.compact(title+id)>=exact(title+id));
    }
  }
  assert.equal(shortPieces().length,table.costs.length);
  for(const [i,piece] of shortPieces().entries()){
    assert.deepEqual(ref(piece),[piece]);assert.equal(exact(piece),Number(table.costs[i]));
  }
  for(let digits=1;digits<=3;digits++)for(let n=0;n<10**digits;n++)
    assert.equal(exact(String(n).padStart(digits,'0')),1);
  for(const bad of [{version:'v2'},{phrases:table.phrases.slice(1)},{costs:table.costs.slice(1)},{costs:'0'+table.costs.slice(1)},
    {phrases:[...table.phrases,table.phrases[0]]}])assert.throws(()=>counters({...table,...bad}));
});
test('L40/L44: compare ASCII boundaries at punctuation, leading zeroes, trailing separators and mixed identifier lengths',()=>{
  let state=9984;
  const chars='0123456789abcdefABCDefghij_.:-';
  function rand(k:number){state=(Math.imul(1103515245,state)+12345)>>>0;return (state>>>5)%k}
  const texts=['0000000','0123ABC..123ab',':abcd:12, as.de_3, ...','_.:3','0, -','-',' :',
    '1.'.repeat(9),'f'.repeat(450),'3'.repeat(4000),'0, 0, 0','a, a-:.-.., _a0','abc_00A-Z.7d-11',
    ...Array.from({length:1024},()=>Array.from({length:1+rand(5)},()=>
      Array.from({length:1+rand(47)},()=>chars[rand(chars.length)]).join('')).join(', '))];
  for(const id of texts){
    const s=full(id),n=exact(s);
    if(id===' :'){assert.equal(methods.compact(s),byteCost(s));continue}
    const parts=splitIdentifier(' '+id);assert.deepEqual(parts,ref(' '+id),id.slice(0,60));
    const counts=[methods.compact(s),methods.numbers(s),methods.sentence(s),methods.bytes(s)];
    assert.ok(counts.every((x,i)=>x>=n&&(!i||x>=counts[i-1]!)),id.slice(0,60));
  }
});
test('L40: unknown languages, grammar, escaped line breaks and reserved-looking literals use conservative bytes',()=>{
  for(const text of ['','库存为零1','新句子 😀','آي-😀; \n','unseen Evidence IDs: 1','constructor','<|endoftext|>',
    ...['','a\nb','..ø','０１２３','𠮷','🛒','1  2','_α','ca\u0000se','1,2',' a','foo\n','%','a\r\n','AC+17'].map(full)]){
    const n=Buffer.byteLength(text);
    for(const count of Object.values(methods) as ((s:string)=>number)[])assert.equal(count(text),n,text);
    assert.ok(n>=exact(text));
  }
});
