import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {getEncoding} from 'js-tiktoken';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {layouts,render,tape,type Tape} from '../scripts/value-prompt/format.ts';
import {auditText} from '../scripts/value-prompt/read.ts';
import {methods,prepare,coverage} from '../scripts/value-prompt/select.ts';

const dataset=JSON.parse(readFileSync('data/mock-v1/files/examples/sample-02.json','utf8'));
const sample=tape(await diagnoseWithTools(dataset.diagnosisCase,createSnapshotReadTools(dataset,versionOf(dataset)),{synthetic:true}),1);
function exercise(n:number):Tape{
  const facts=Array.from({length:n},(_,i)=>{
    const f=sample.facts[i%sample.facts.length]!;
    const slot=(i*7+n)%4;
    return {...f,slot,item:{...f.item,evidenceId:'ev-0'+i,explanation:'词'.repeat((i+2*n)%5+1)},
      numbers:Array.from({length:(i*11+n)%12+1},(_,j)=>j+1+(i*3)%12),quality:(n+i)%4};
  });
  return {...sample,facts};
}
// A separate exhaustive bit search, with no call to the candidate generator or objective.
function oracle(q:Tape){
  const options=[];
  for(let mask=1;mask<1<<q.facts.length;mask++){
    const chosen=q.facts.filter((_,i)=>mask&(1<<i));
    const slots=new Set(chosen.map(f=>f.slot));
    if(slots.size!==chosen.length)continue;
    const breadth=new Set(chosen.map(f=>Math.floor(f.slot/2))).size;
    const paired=[0,2].filter(s=>slots.has(s)&&slots.has(s+1)).length;
    const objection=[1,3].filter(s=>slots.has(s)).length;
    const utility=chosen.reduce((a,f)=>a+f.quality,0);
    const ids=chosen.map(f=>f.item.evidenceId).join(',');
    for(const layout of layouts){
      const body=render(q,chosen,layout);
      options.push({body,cost:body.length,breadth,paired,objection,utility,ids,layout});
    }
  }
  return options.sort((a,b)=>b.breadth-a.breadth||b.paired-a.paired||b.objection-a.objection||b.utility-a.utility||
    a.cost-b.cost||a.ids.localeCompare(b.ids)||layouts.indexOf(a.layout)-layouts.indexOf(b.layout));
}
test('R597–R600: ordered tuple agrees with exhaustive masks under tight, interior and generous whole-string limits',()=>{
  for(let n=0;n<=8;n++){
    const q=exercise(n),ordered=oracle(q),plan=prepare(q,s=>s.length);
    const sizes=[...new Set(ordered.map(r=>r.cost))].sort((a,b)=>a-b);
    const checks=[1,60000,...sizes.filter((_,i)=>i%5===0).flatMap(n=>[n-1,n,n+1])];
    for(const cost of checks){
      const {joint,rows,copies,runs}=plan(cost+192,192);
      const expected=ordered.find(v=>v.cost<=cost);
      assert.equal(joint.selected?.body,expected?.body);
      for(const fixed of [rows,copies,runs])if(fixed.selected){
        const e=ordered.find(v=>v.cost<=cost&&v.layout===fixed.selected!.layout);
        assert.equal(fixed.selected.body,e?.body);
      }
    }
  }
});
test('R600/R605: re-count both vocabularies, reject over-budget approximations, never emit part of a row',()=>{
  for(const vocab of ['cl100k_base','o200k_base'] as const){
    const enc=getEncoding(vocab),count=(s:string)=>enc.encode(s,[],[]).length;
    const plan=prepare(sample,count);
    const all=plan(65536,192).joint.selected!;
    assert.ok(all);
    const cap=all.cost+192;
    assert.equal(plan(cap,192).joint.selected!.body,all.body);
    assert.notEqual(plan(cap-1,192).joint.selected?.body,all.body);
    let rejected=0;
    const seen=new Set<string>();
    for(let max=200;max<=cap;max+=13){
      const result=plan(max,192);
      for(const key of methods){
        const {selected,blocked}=result[key];
        if(blocked){rejected++;assert.equal(selected,null);assert.ok(['separate','explanation'].includes(key))}
        if(!selected)continue;
        assert.ok(selected.cost+192<=max);
        if(!seen.has(selected.body)){
          assert.equal(count(selected.body),selected.cost);
          const check=auditText(sample,selected.body);
          assert.deepEqual(check.ids,selected.ids);
          assert.equal(check.points.length,selected.rows);
          seen.add(selected.body);
        }
      }
    }
    assert.ok(rejected>0);
  }
});
test('R597/R603: edge counts, rejected totals, invalid counters and bounded combinations',()=>{
  assert.deepEqual(coverage(0),{topics:0,paired:0,against:0});
  assert.deepEqual(coverage(11),{topics:2,paired:1,against:2});
  assert.deepEqual(coverage(15),{topics:2,paired:2,against:2});
  assert.throws(()=>prepare(exercise(32),s=>s.length));
  for(const value of [0,NaN,Infinity,7.1,-2])assert.throws(()=>prepare(sample,()=>value));
  const plan=prepare(sample,s=>s.length);
  for(const pair of [[0,0],[10,11],[5,-1],[34,1.5],[65537,1],[NaN,0]])assert.throws(()=>plan(pair[0]!,pair[1]!));
  assert.equal(plan(50,50).joint.selected,null);
});
