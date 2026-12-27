import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {hash} from 'node:crypto';
import {summarizeSoak} from '../scripts/operator-soak.ts';
import {reviewTrial,pairedQuarters,quantiles,checkReads,trialKeys} from '../scripts/long-run-review.ts';

const bytes=readFileSync('eval/archive/operator-interrupted.ndjson');
const [header,...list]=bytes.toString().trim().split('\n').map(line=>JSON.parse(line));
const encode=(...entries:any[])=>Buffer.from(entries.map(x=>JSON.stringify(x)).join('\n')+'\n');

test('R320–324: a historical incomplete trial stays separate with the original gap and correct controlled failure counts',async()=>{
  const m=await reviewTrial('interrupted',bytes);
  assert.equal(m.state,'unfinished');
  assert.equal(m.qualified,false);
  assert.equal(m.finished,373);
  assert.equal(m.planned,2270);
  assert.equal(m.status.failureModes,193);
  assert.equal(m.status.completed,857);
  assert.equal(m.status.accepted,1509);
  assert.equal(m.status.renewals,17);
  assert.equal(m.status.concurrentCopies,373*6);
  assert.equal(m.status.replayed,2238);
  assert.equal(m.status.afterEndReplays,373);
  assert.equal(m.status.rejectedHttp,373*7-94);
  assert.equal(m.status.http,11962);
  assert.deepEqual(m.early,[{wave:270,actualMs:29984}]);
  assert.equal(m.combinations,59);
  assert.equal(m.matrix.length,13);
  assert.equal(m.matrix.flat().reduce((a,b)=>a+b),373);
  assert.equal(m.durations.timeout.n,7);
  assert.equal(m.durations.complete.n,94);
  assert.equal(m.reads.total,5491);
  assert.equal(m.reads.jobs,3941);
  assert.equal(m.reads.direct,1550);
  assert.equal(m.clocks,null);
  assert.equal(m.checksum,hash('sha256',bytes));
  assert.deepEqual(trialKeys,['interrupted','repeat','guarded','before','current']);
});
test('R320: cannot load a trial as a different run, even if the method is identical',async()=>{
  for(const key of ['repeat','guarded','before','current'] as const)await assert.rejects(reviewTrial(key,bytes));
  const [first,...rest]=list;
  for(const mutation of [{...header,options:{...header.options,rounds:373}},
    {...header,options:{...header.options,localTokenizer:false}},{...header,node:'v23.0.0'},
    {...header,source:{...header.source,files:[]}}])
    await assert.rejects(reviewTrial('interrupted',encode(mutation,first,...rest)));
  const m=await reviewTrial('interrupted',Buffer.concat([bytes,Buffer.from('{"ind')]));
  assert.equal(m.trailingBytes,5);
  assert.equal(m.qualified,false);
});
test('R321: even consistent counters cannot turn a truncated, failed or incorrectly closed run into a pass',async()=>{
  const summary=summarizeSoak(list);
  const fields={finishedAt:new Date(list.at(-1).end).toISOString(),summary,
    rowsHash:hash('sha256',JSON.stringify(list))};
  await assert.rejects(reviewTrial('interrupted',encode(header,...list,{complete:true,...fields})));
  const failed=await reviewTrial('interrupted',encode(header,...list,{complete:false,finishedAt:fields.finishedAt,error:'PrivateName'}));
  assert.equal(failed.state,'failed');
  assert.equal(failed.qualified,false);
  assert.ok(!JSON.stringify(failed).includes('PrivateName'));
});
test('R325: latency statistics pair the same input/mode across nonoverlapping quarters only',()=>{
  assert.deepEqual(quantiles([]),null);
  assert.deepEqual(quantiles([3,1,4,2]),{min:1,p50:2,p95:4,p99:4,max:4});
  const m=pairedQuarters([['a',5],['a',9],['b',11],['a',0],['a',0],['a',0],
    ['b',0],['b',0],['c',0],['a',10],['a',20],['c',40]].map(([id,ms])=>({id:String(id),ms:Number(ms)})));
  assert.equal(m.window,3);
  assert.equal(m.common,1);
  assert.equal(m.firstOnly,1);
  assert.equal(m.lastOnly,1);
  assert.deepEqual(m.delta,quantiles([5]));
  assert.equal(pairedQuarters([{id:'a',ms:4}]).delta,null);
});
test('R328: compare actual logical and physical reads even when a manipulated row preserves terminal totals',()=>{
  const totals=checkReads(list);
  assert.equal(totals.direct,1550);
  for(const key of ['adapters','reads','repairs','blocked','revisions','timedOut','disconnected','shutDown']){
    const copy=structuredClone(list);
    if(key==='adapters')copy[8].adapters++;
    else if(['reads','repairs','blocked','revisions'].includes(key))copy[8].counts[key]++;
    else copy[8].direct[key]++;
    assert.throws(()=>checkReads(copy),key);
  }
});
test('R329: reject impossible renewal origins, unexpected fields and negative count offsets',async()=>{
  const index=list.findIndex(x=>x.renew);
  const bads=[
    (r:any[])=>{r[index].renewAge=600_501;},
    (r:any[])=>{r[index].renewAge+=r[0].end-r[0].at+1;},
    (r:any[])=>{r[0].note='outside protocol';},
    (r:any[])=>{r[4].counts.extra=0;},
    (r:any[])=>{r[7].counts.blocked=-1;r[7].counts.repairs=1;},
    (r:any[])=>{r[8].direct.shutDown=1;r[8].direct.disconnected=-1;},
    (r:any[])=>{r[9].waveMs=0.2;},
  ];
  for(const alter of bads){
    const sample=structuredClone(list.slice(0,index+1));
    alter(sample);
    await assert.rejects(reviewTrial('interrupted',encode(header,...sample)));
  }
  await assert.rejects(reviewTrial('interrupted',encode({...header,flag:true},list[0])));
});
