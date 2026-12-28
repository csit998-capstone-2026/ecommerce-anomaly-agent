import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getEncoding} from 'js-tiktoken';
import {readFile} from 'node:fs/promises';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {tape} from '../scripts/value-prompt/format.ts';
import {methods,prepare} from '../scripts/value-prompt/select.ts';
import {score,limits,entries,aggregate,paired,eligible,gate} from '../scripts/value-prompt/grade.ts';

const data=JSON.parse(await readFile('data/mock-v1/files/examples/sample-02.json','utf8'));
const r=await diagnoseWithTools(data.diagnosisCase,createSnapshotReadTools(data,versionOf(data)),{synthetic:true});
const q=tape(r,1);
const enc=getEncoding('cl100k_base'),count=(s:string)=>enc.encode(s,[],[]).length;
const select=prepare(q,count),table=limits.map(n=>select(n,192));
const card=score(q,table,count);
const rank=limits.indexOf(1024);
test('R603: both topics alone do not establish that every available side fits',()=>{
  const all=aggregate([card],rank);
  assert.equal(card.available,13);
  assert.equal(all.available,1);
  assert.equal(all.methods.joint.complete,1);
  assert.equal(all.methods.joint.both,1);
  const short=aggregate([card],limits.indexOf(768));
  assert.equal(short.methods.joint.complete,0);
  assert.equal(short.methods.joint.both,1);
  assert.equal(short.methods.joint.against,0);
  assert.equal(short.methods.explanation.blocked,1);
  assert.equal(short.methods.explanation.published,0);
  assert.equal(eligible(5),true);assert.equal(eligible(3),false);
  const no=aggregate([card],0);
  assert.equal(no.available,1);assert.equal(no.methods.joint.published,0);
  const group=Array(13).fill(card);
  const pairing=paired([group,group],rank);
  assert.deepEqual(pairing.runs,{win:0,tie:26,loss:0,groups:{win:0,tie:2,loss:0},interval:{pp:0,lower:0,upper:0}});
  assert.equal(pairing.rows.win,26);
  assert.equal(pairing.rows.interval.lower,100);
  assert.equal(gate(all,all),'optional');
});
test('R605: independently remeasure selected material and cross-check choice metadata',()=>{
  for(const key of ['cost','rows','mask','body','layout','ids']){
    const copy=structuredClone(table);
    const option=copy[rank]!.joint.selected! as any;
    option[key]=({body:option.body+' ',cost:option.cost-1,rows:1,mask:0,layout:'wrong',ids:[]})[key];
    assert.throws(()=>score(q,copy,count),key);
  }
  const clipped=structuredClone(table);
  clipped[0]!.joint.selected=clipped[rank]!.joint.selected;
  assert.throws(()=>score(q,clipped,count));
});
test('R607: invalid IDs, impossible reference masks, wrong limits and impossible blocked methods invalidate the record',()=>{
  assert.equal(entries(card,rank).length,methods.length);
  const edits=[
    (d:any)=>d.grid[rank][0]=9000,
    (d:any)=>d.grid[rank][methods.indexOf('joint')]=-1,
    (d:any)=>d.keys[0][1]=15,
    (d:any)=>d.grid.pop(),
    (d:any)=>d.keys[0][2]=100000,
    (d:any)=>d.grid[0][0]=d.grid[rank][0],
    (d:any)=>d.keys[0][3]=0,
    (d:any)=>d.digest='1'
  ];
  for(const change of edits){
    const copy=structuredClone(card);change(copy);
    assert.throws(()=>entries(copy,rank));
  }
});
