import {test} from 'node:test';
import assert from 'node:assert/strict';
import {packetBook,compact,expand,renderPacket,readPacket,selectPacket,standaloneBody} from '../src/algorithms/context-packet.ts';
import {localTokenizer} from '../src/algorithms/token-counter.ts';

const source=()=>{
  const key={caseId:'c',storeId:'商店',skuId:'款式'};
  const observations=Array.from({length:12},(_,i)=>({...key,metric:'units_sold',
    observedDate:'2026-11-'+String(i+1).padStart(2,'0'),source:'a',observationId:'原始编号\\_'+(i+10)}));
  const ref=(i:number)=>observations[i-1]!.observationId;
  const fact={caseId:'c',cause:'stockout',strength:1,temporalMatch:0.8,quality:0.9};
  return {diagnosisCase:key,observations,ranking:[{cause:'stockout'}],verification:{laterCause:'traffic_decline'},
    evidence:[
      {...fact,evidenceId:'e1',polarity:'supports',explanation:'库存记录为 0。',observationIds:[ref(4),ref(1),ref(3),ref(2),ref(11),ref(8)]},
      {...fact,evidenceId:'e2',polarity:'contradicts',explanation:'早于缺货日，已经出现下跌。',observationIds:[ref(2)]},
      {...fact,evidenceId:'e3',cause:'traffic_decline',polarity:'supports',explanation:'访客也减少。',observationIds:[ref(6),ref(8)]},
    ]} as any;
};
test('R213: exhaustive row-set round trips and bounded rejection of invalid syntax',()=>{
  for(let i=1;i<4096;i++){
    const chosen=Array.from({length:12},(_,k)=>k+1).filter(n=>i&(1<<(n-1)));
    assert.deepEqual(expand(compact(chosen),12),chosen);
  }
  assert.equal(compact([1,2,3,4,8,11]),'1-4,8,11');
  for(const text of ['','-1','1-5000000000','2-1','2-2','01-2','1,1','2,1','1, 3','1-3,3-5','1-3,8-9,','0','NaN']){
    assert.throws(()=>expand(text,12),text);
  }
  assert.throws(()=>compact([1,1,3]));
  assert.throws(()=>compact([2,1]));
});
test('R213/214: set references survive source order, different identifiers and distinct sources; reject ambiguous binding',()=>{
  const count=(s:string)=>s.length;
  const input=source();
  input.observations.push({...input.observations[1],source:'b',observationId:'alternate'});
  const book=packetBook(input);
  const a=renderPacket(book,'mixed',book.facts,count);
  assert.deepEqual(readPacket(book,a).map(e=>e.evidenceId),['e1','e2','e3']);
  assert.doesNotMatch(a,/商店|款式|原始编号/);
  assert.match(standaloneBody(book,a),/原始编号/);
  assert.doesNotMatch(standaloneBody(book,a),/alternate/);
  const variant=structuredClone(input);
  variant.observations.reverse();
  variant.observations.forEach(o=>o.observationId='r-'+o.observationId);
  variant.evidence.forEach(e=>e.observationIds=e.observationIds.map(s=>'r-'+s));
  const b=packetBook(variant);
  assert.equal(renderPacket(b,'mixed',b.facts,count),a);
  assert.notEqual(renderPacket(b,'raw',b.facts,count),renderPacket(book,'raw',book.facts,count));
  for(const change of [
    d=>d.observations.push({...d.observations[0],observationId:'another'}),
    d=>d.observations.push({...d.observations[0],source:'another'}),
    d=>d.observations[0].caseId='other',d=>d.evidence[0].caseId='other',
    d=>d.evidence[0].observationIds.push('lost'),d=>d.evidence[0].observationIds.push(d.observations[0].observationId),
    d=>d.evidence[0].evidenceId='e3']){
    const copy=structuredClone(input);change(copy);assert.throws(()=>packetBook(copy));
  }
  assert.throws(()=>readPacket(book,a.replace('库存记录','假记录')));
  const damaged=JSON.parse(a);
  damaged.facts[0].rows='1-7';
  assert.notEqual(JSON.stringify(damaged),a);
  assert.throws(()=>readPacket(book,JSON.stringify(damaged)));
});
test('R215: apply the hard budget after serializing, keep the lead and its direct counter together if possible',async()=>{
  const book=packetBook(source());
  const count=await localTokenizer();
  for(const style of ['raw','ordinal','range','mixed','pointer'] as const){
    const both=renderPacket(book,style,book.facts.slice(0,2),count);
    const full=renderPacket(book,style,book.facts,count);
    const n=count(both);
    const options=[1,n-1,n,count(full),count(full)+1];
    const choices=selectPacket(book,style,options,count);
    assert.equal(choices[0],null);
    assert.equal(choices[1]?.both||false,false);
    assert.equal(choices[2]?.body,both);
    assert.ok(choices[2]?.both&&choices[2]?.lead&&choices[2]?.direct);
    assert.equal(choices[3]?.body,full);
    for(const [i,r] of choices.entries())if(r){
      assert.equal(count(r.body),r.tokens);
      assert.ok(r.tokens<=options[i]!);
      const restored=readPacket(book,r.body);
      assert.ok(restored.length>0);
      if(style!=='pointer')for(const one of restored){
        const actual=source().evidence.find(e=>e.evidenceId===one.evidenceId);
        assert.deepEqual(one.observationIds.toSorted(),actual.observationIds.toSorted());
      }
    }
  }
});
test('R215: explicit empty, no header fit and approximate mode for larger inputs',()=>{
  const d=source();
  d.evidence=[];
  const count=(s:string)=>s.length;
  assert.deepEqual(selectPacket(packetBook(d),'range',[128,512],count),[null,null]);
  const big=source();
  for(let i=0;i<9;i++)big.evidence.push({...big.evidence[0],evidenceId:'f'+i,explanation:'其他 '+i});
  const choices=selectPacket(packetBook(big),'mixed',[1,300,4096],count);
  assert.equal(choices[0],null);
  assert.ok(choices[1]!.tokens<=300);
  assert.equal(choices[2]!.exact,false);
  assert.equal(choices[2]!.items,12);
  assert.throws(()=>selectPacket(packetBook(big),'mixed',[-1],count));
  assert.throws(()=>selectPacket(packetBook(big),'mixed',[512],()=>0));
});
