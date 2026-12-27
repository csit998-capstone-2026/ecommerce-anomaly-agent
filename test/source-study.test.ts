import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getEncoding} from 'js-tiktoken';
import {casesFor} from '../scripts/market/generate.ts';
import {experiment as prior,fragment} from '../scripts/value-study.ts';
import {inputs,sourceVersions,rotate,compare,panel,validate,type Grid} from '../scripts/source-sequence/study.ts';

test('R618: freeze the 24 old examples separately from the additional 69 products per condition',()=>{
  const queue=inputs();
  assert.equal(queue.length,369);
  assert.deepEqual(queue.slice(0,24).map(p=>p.product),Array.from({length:24},(_,i)=>i+3));
  assert.ok(queue.slice(0,24).every(p=>p.layer==='recovery'&&p.style==='alternate'));
  for(const style of sourceVersions){
    const group=queue.slice(24).filter(x=>x.style===style);
    assert.equal(group.length,69);assert.equal(group[0]!.product,27);assert.equal(group.at(-1)!.product,95);
  }
});
test('R618: same labels per date and product across scenarios, no edits except source',()=>{
  const market=casesFor('confirmation',0);
  const raw=market[0]!.input,other=market.at(-1)!.input;
  const before=JSON.stringify(market);
  const sources=(input:typeof raw)=>input.observations.map(o=>o.source);
  for(const style of sourceVersions){
    const a=rotate(raw,0,style);
    assert.deepEqual(a,rotate(raw,0,style));
    assert.deepEqual(sources(a),sources(rotate(other,0,style)));
    const items=a.observations.filter(o=>o.metric==='visitors');
    const changes=items.slice(1).filter((o,i)=>items[i]!.source!==o.source);
    if(style==='alternate'){assert.equal(changes.length,27);assert.deepEqual(a,fragment(raw))}
    if(style==='weekday')assert.equal(changes.length,7+(items[0]!.source===items.at(-1)!.source?1:0));
    if(style==='switch'){assert.equal(changes.length,1);assert.equal(changes[0]!.observedDate,a.diagnosisCase.anomalyWindow.start)}
    if(style==='irregular')assert.equal(new Set(items.map(o=>o.source)).size,4);
    if(style==='original')assert.deepEqual(a,raw);
    for(const [i,o] of a.observations.entries())o.source=raw.observations[i]!.source;
    assert.deepEqual(a,raw);assert.equal(JSON.stringify(market),before);
  }
});
test('R619: compare old cells by actual measured body, verify each source and reject damaged records',async()=>{
  const enc=getEncoding('cl100k_base'),count=(s:string)=>enc.encode(s,[],[]).length;
  const item=casesFor('confirmation',1).find(p=>p.truth.scenario==='visits')!.input;
  const base=await prior(item,count);
  for(const style of ['original','alternate'] as const){
    const d=rotate(item,1,style);
    const anchor=style==='original'?base:await prior(d,count);
    const result=await compare(d,count);
    validate(result,d,anchor,true);
    assert.equal(result.decision,base.decision);
    for(const alter of [(r:any)=>r.version='a'.repeat(64),(r:any)=>r.decision='b'.repeat(64),(r:any)=>r.reads+=1,
      (r:any)=>r.cards.pop(),(r:any)=>r.cards[0].grid[0].push(0),(r:any)=>r.cards[0].keys[0][2]=99999,
      (r:any)=>r.cards[0].grid[2][1]=0,(r:any)=>r.cards[0].digest='invalid']){
      const changed=structuredClone(result);alter(changed);
      assert.throws(()=>validate(changed,d,anchor,true));
    }
  }
});
test('R620: paired exposure is fixed at the number of products, including empty responses',()=>{
  function card(change:boolean):Grid{
    return {available:5,keys:[[0,1,401,12],[3,5,508,17],[4,5,491,17]],digest:'d'.repeat(64),
      grid:[[1,2,3],change?[1,2,3]:[2,2,3],[1,2,3]]};
  }
  const stats=panel([[card(true),card(false)],[card(false),card(false)]],1);
  assert.equal(stats.n,4);assert.equal(stats.groups,2);
  assert.equal(stats.methods.cycle.complete,4);
  assert.equal(stats.compared.old.win,1);
  assert.equal(stats.compared.old.interval.pp,25);assert.equal(stats.compared.daily.interval.pp,0);
});

test('R620–622: strict promotion requires a gain over the stronger source array, without a loss',async()=>{
  const {adoption}=await import('../scripts/source-study.ts');
  const make=(old:number,daily:number,cycle:number)=>({methods:{old:{complete:old},daily:{complete:daily},cycle:{complete:cycle}},
    compared:{old:{loss:0},daily:{loss:0}}});
  assert.deepEqual(adoption(make(0,2,3)),{gainOverOriginal:true,additionalGain:true});
  assert.deepEqual(adoption(make(0,3,3)),{gainOverOriginal:true,additionalGain:false});
  assert.deepEqual(adoption(make(0,0,0)),{gainOverOriginal:false,additionalGain:false});
  const bad=make(1,2,3);bad.compared.daily.loss++;
  assert.throws(()=>adoption(bad));
});
