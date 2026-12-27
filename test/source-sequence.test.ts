import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {render,tape,type Value} from '../scripts/value-prompt/format.ts';
import {auditText} from '../scripts/value-prompt/read.ts';
import {shortest,encode,decode,rewrite,inspect} from '../scripts/source-sequence/codec.ts';

test('R614/R623: shortest repeat includes partial periods and matches exhaustive prefix testing',()=>{
  const direct=(s:number[])=>{
    for(let i=1;i<=s.length;i++)if(s.every((v,j)=>s[j%i]===v))return s.slice(0,i);
    throw Error('no finite replay');
  };
  let count=0;
  for(let n=1;n<=9;n++)for(let i=0;i<3**n;i++){
    const s=Array.from({length:n},(_,j)=>1+Math.floor(i/3**j)%3);
    assert.deepEqual(shortest(s),direct(s));count++;
  }
  assert.equal(count,29523);assert.throws(()=>shortest([]));
  assert.deepEqual(shortest([7,3,7,3,7]),[7,3]);
  assert.deepEqual(shortest([1,2,3,1,2,1]),[1,2,3,1,2]);
  assert.deepEqual(shortest([1,2,3,1,2,4]),[1,2,3,1,2,4]);
});

const values:Value[]=[
  [1,'visitors',12,'2024-02-27','valid',19],[2,'visitors',9,'2024-02-28','missing',null],
  [3,'visitors',12,'2024-02-29','error',null],[4,'visitors',9,'2024-03-01','stale',0],
  [5,'visitors',12,'2024-03-02','undated',0],
  [6,'visitors',31,'2024-03-02','valid',0], // two sources for one day
  [7,'visitors',9,'2024-03-04','valid',13], // no March 3
  [9,'visitors',9,'2024-03-05','valid',13], // row 8 not in citation
  [10,'price',2,'2024-03-06','valid',34.56]];
for(const layout of ['daily','cycle'] as const)test('R613/R616: reconstruct all row identities and values for '+layout,()=>{
  const parts=encode(values,layout);
  assert.equal(parts.length,5);
  assert.deepEqual(parts.map(p=>p[0]),[1,6,7,9,10]);
  assert.deepEqual(parts[0]![2],layout==='daily'?[12,9,12,9,12]:[12,9]);
  assert.deepEqual(decode(parts,10,layout),values);
  assert.ok(!JSON.stringify(parts).includes('2024-03-03'));
  for(const mutate of [(p:any)=>p[0][2]=[],(p:any)=>p[0][2]=[1,2,3,4,5,6],(p:any)=>p[0][2][0]=0,
    (p:any)=>p[0][2][0]=2049,(p:any)=>p[0][2][0]=9.5,(p:any)=>p[0][2][0]='2',
    (p:any)=>p[0][3]='2024-02-30',(p:any)=>p[0][0]=2,(p:any)=>p[1][0]=2,
    (p:any)=>p[0][4][2]=['error',0],(p:any)=>p[0][4][1]=['valid',0],(p:any)=>p[0][4]=[],
    (p:any)=>p[0][3]='9999-12-31',(p:any)=>p.push(p[0]),
    (p:any)=>p[0][2]=layout==='daily'?[12,9]:[12,9,12,9,12]]){
    const bad=structuredClone(parts);mutate(bad);assert.throws(()=>decode(bad,10,layout));
  }
  assert.throws(()=>decode(parts,9,layout));
  assert.throws(()=>decode(parts,9999999,layout));
});

test('R616/R628: a changed source, invented number or omitted row cannot pass inspection',async()=>{
  const sample=JSON.parse(readFileSync('data/mock-v1/files/examples/sample-02.json','utf8'));
  const r=await diagnoseWithTools(sample.diagnosisCase,createSnapshotReadTools(sample,versionOf(sample)),{synthetic:true});
  const q=tape(r,1),a=q.facts.find(f=>f.slot===0)!,b=q.facts.find(f=>f.slot===3)!;
  const chosen=q.facts.filter(f=>f===a||f===b);
  const plain=render(q,chosen,'runs');
  const truth=auditText(q,plain);
  assert.deepEqual(inspect(q,plain),truth);
  for(const layout of ['daily','cycle'] as const){
    const text=rewrite(plain,layout);
    assert.equal(JSON.parse(text).layout,layout);assert.deepEqual(inspect(q,text),truth);
    for(const bad of [(v:any)=>v.values[0][2][0]+=4,(v:any)=>v.values[0][4].pop(),
      (v:any)=>v.values[0][4][0]=11111,(v:any)=>v.format='short',(v:any)=>v.facts.reverse(),
      (v:any)=>v.facts[0].text='different',(v:any)=>v.layout='rows',(v:any)=>v.fake=true]){
      const changed=JSON.parse(text);bad(changed);assert.throws(()=>inspect(q,JSON.stringify(changed)));
    }
    assert.throws(()=>inspect(q,text+' '));assert.throws(()=>inspect(q,text.replace('{','{"days":0,"days":1,')));
    for(const s of [r.diagnosisCase.storeId,r.diagnosisCase.skuId,r.diagnosisCase.caseId])assert.ok(!text.includes(s));
  }
});
