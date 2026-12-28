import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {getEncoding} from 'js-tiktoken';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {tape,render,type Tape} from '../scripts/value-prompt/format.ts';
import {prepare} from '../scripts/value-prompt/select.ts';
import {inspect,rewrite} from '../scripts/source-sequence/codec.ts';
import {plan} from '../scripts/source-sequence/choose.ts';

const raw=JSON.parse(readFileSync('data/mock-v1/files/examples/sample-02.json','utf8'));
async function sample(form:string){
  const d=structuredClone(raw);
  for(const [i,o] of d.observations.entries())o.source=form==='switch'?o.source+'-bank'+(Date.parse(o.observedDate)/86400000%2):
    form==='distinct'?'branch'+i:o.source;
  const r=await diagnoseWithTools(d.diagnosisCase,createSnapshotReadTools(d,versionOf(d)),{synthetic:true});
  return tape(r,1);
}

function brute(q:Tape,count:(s:string)=>number){
  const options=[];
  for(let n=1;n<2**q.facts.length;n++){
    const facts=q.facts.filter((_,i)=>n&(1<<i));
    const slots=new Set(facts.map(f=>f.slot));
    if(slots.size!==facts.length)continue;
    const topics=new Set(facts.map(f=>f.item.cause));
    const paired=[...topics].filter(key=>facts.filter(f=>f.item.cause===key).length===2).length;
    const contra=facts.filter(f=>f.item.polarity==='contradicts').length;
    const quality=facts.reduce((s,f)=>s+f.quality,0);
    const key=facts.map(f=>f.item.evidenceId).join('\0');
    const source=render(q,facts,'runs');
    for(const [style,body] of [source,render(q,facts,'copies'),render(q,facts,'rows'),rewrite(source,'daily'),rewrite(source,'cycle')].entries())
      options.push({style,body,cost:count(body),topics:topics.size,paired,contra,quality,key});
  }
  options.sort((a,b)=>b.topics-a.topics||b.paired-a.paired||b.contra-a.contra||b.quality-a.quality||
    a.cost-b.cost||(a.key<b.key?-1:a.key>b.key?1:a.style-b.style));
  return options;
}
const enc=getEncoding('cl100k_base'),count=(s:string)=>enc.encode(s,[],[]).length;
for(const form of ['regular','switch','distinct'])test('R615/R624: brute comparison on exact token boundaries for '+form,async()=>{
  const q=await sample(form);
  const saved=JSON.stringify(q);
  const all=brute(q,count),choice=plan(q,count),previous=prepare(q,count);
  const modes=new Set<string>();
  const done=new Set<string>();
  const cuts=new Set(all.flatMap(o=>[o.cost-1,o.cost,o.cost+1]));
  for(const cap of cuts){
    const result=choice(cap+192,192);
    assert.equal(result.old?.body,previous(cap+192,192).joint.selected?.body);
    for(const [key,max] of Object.entries({old:2,daily:3,cycle:4})){
      const truth=all.find(o=>o.style<=max&&o.cost<=cap);
      const v=result[key as keyof typeof result];
      assert.equal(v?.body,truth?.body);
      if(!v)continue;
      modes.add(v.layout);
      if(done.has(v.body))continue;
      done.add(v.body);
      assert.equal(v.cost,count(v.body));
      const check=inspect(q,v.body);
      assert.deepEqual(check.ids,v.ids);assert.equal(check.points.length,v.rows);
    }
  }
  if(form==='switch')assert.ok(modes.has('cycle'));
  if(form==='distinct')assert.ok(modes.has('daily'));
  assert.equal(JSON.stringify(q),saved);
  for(const [cap,res] of [[5,6],[-1,0],[65537,100],[1.5,0],[1,-1],[NaN,0]])assert.throws(()=>choice(cap!,res!));
  assert.equal(choice(1024,1024).cycle,null);
});
test('R615: do not pay for new notation when the old body fits at equal cost',async()=>{
  const q=await sample('switch');
  const c=plan(q,()=>123);
  const result=c(123,0);
  assert.equal(result.old!.layout,'runs');assert.deepEqual(result.cycle,result.old);
  assert.deepEqual(result.daily,result.old);
  for(const bad of [()=>0,()=>-2,()=>.3,()=>Infinity])assert.throws(()=>plan(q,bad));
  assert.throws(()=>plan({...q,facts:[...q.facts,...Array(31).fill(q.facts[0])]},count));
});
