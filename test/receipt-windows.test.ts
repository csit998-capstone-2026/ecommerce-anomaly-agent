import test from 'node:test';
import assert from 'node:assert/strict';
import {windowPlan,rotate,sourceSet,sampleFor} from '../scripts/residence/plan.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {analyze,timing,expected,links,parseLog,windowStats} from '../scripts/residence/review.ts';

test('R567–569: 72 rounds cover six fixed files in each role and at every size, versions never leak across rounds',async()=>{
  const p=windowPlan('official');
  assert.deepEqual([p.rounds,p.interval,p.recheck,p.recover,p.ttl,p.capacity],[72,720000,540000,660000,600000,20]);
  assert.equal(windowPlan('short').rounds,1);
  assert.equal(windowPlan('rotation').rounds,18);
  assert.equal(windowPlan('rotation').ttl,11000);
  const bank=await sourceSet(),save=structuredClone(bank),versions=new Set<string>();
  const cells=new Map<string,number>();
  for(let n=0;n<p.rounds;n++){
    const d=rotate(n);
    assert.deepEqual(d.widths.toSorted((a,b)=>a-b),[320,768,1360]);
    assert.notEqual(d.first,d.kept);
    d.widths.forEach((w,i)=>{
      const key=[i,w,i===2?d.kept:d.first].join('/');
      cells.set(key,1+(cells.get(key)??0));
    });
    for(let slot=0;slot<=20;slot++){
      const item=sampleFor(bank,n,slot),version=versionOf(item);
      assert.ok(!versions.has(version));versions.add(version);
      const raw=bank[slot===0?d.first:slot===1?d.kept:(n+slot)%6];
      assert.equal(item.synthetic,true);
      assert.deepEqual(item.observations.map(x=>x.value),raw.observations.map(x=>x.value));
      assert.ok(item.observations.every(x=>x.caseId===item.diagnosisCase.caseId));
    }
  }
  assert.equal(cells.size,54);assert.ok([...cells.values()].every(n=>n===4));assert.equal(versions.size,1512);
  assert.deepEqual(bank,save);
  assert.throws(()=>sampleFor(bank,-1,0));assert.throws(()=>sampleFor(bank,0,21));
});
test('R572–577: a true lifetime and a scheduling tolerance are separate checks',()=>{
  const schedule=windowPlan('official');
  const frame={start:200,settled:3500,openEnd:6500,protectedAt:540000,protectedEnd:540300,
    lateAt:660000,end:660600};
  assert.deepEqual(timing(schedule,0,frame),[]);
  for(const [field,value] of Object.entries({protectedAt:525001,lateAt:675000,start:15000}))
    assert.deepEqual(timing(schedule,0,{...frame,[field]:value,settled:18000,openEnd:20000,end:680000}),[]);
  assert.ok(timing(schedule,0,{...frame,protectedAt:500000}).includes('protected-schedule'));
  assert.ok(timing(schedule,0,{...frame,protectedEnd:600200}).includes('protected-age'));
  assert.ok(timing(schedule,0,{...frame,lateAt:603499}).includes('late-age'));
  assert.ok(timing(schedule,0,{...frame,openEnd:92000}).includes('opening-slow'));
  assert.ok(timing(schedule,1,frame).includes('start-schedule'));
  assert.ok(timing(schedule,0,{...frame,protectedEnd:3200}).includes('time-order'));
  assert.ok(timing(schedule,0,{...frame,lateAt:NaN}).includes('invalid-time'));
});
test('R574–581: independent counts detect hidden resubmission, missing aliases, secret fields and changed capacity',()=>{
  const a=expected(0,'opening',81);
  assert.deepEqual([a.accepted,a.completed,a.retained,a.evictions,a.protected,a.reclaimed,a.found,a.gone,a.unknown],
    [21,21,20,1,2,0,1,1,0]);
  const b=expected(71,'after',6431);
  assert.deepEqual([b.accepted,b.completed,b.retained,b.evictions,b.protected,b.reclaimed,b.found,b.gone,b.unknown],
    [1512,1512,20,1492,0,1564,144,144,72]);
  const e={...a,activeJoins:1,reportJoins:0};
  assert.doesNotThrow(()=>windowStats(e,0,'opening',81));
  for(const patch of [{reclaimed:4},{protected:3},{found:0},{reads:82},{accepted:22},{replayed:1},{verified:79},
      {reportJoins:1},{activeJoins:-1,reportJoins:2},{activeJoins:0.5,reportJoins:0.5},
      {unknown:1},{key:'must never be logged'}]){
    assert.throws(()=>windowStats({...e,...patch},0,'opening',81));
  }
});
test('R579–581: canonical line order and full tails are mandatory for completed evidence',()=>{
  const seq=[{tag:'header',v:1},{tag:'opening',n:0},{tag:'protected',n:0},{tag:'after',n:0}];
  const raw=links(seq);
  assert.deepEqual(parseLog(raw).events,seq);
  const parts=raw.trimEnd().split('\n');
  for(const invalid of [parts.toReversed().join('\n')+'\n',raw.replace('protected','changed'),raw.replace('1','001'),
    [parts[0],parts[2],parts[3]].join('\n')+'\n',raw+'\n',raw.slice(0,-1),raw+'{']){
    assert.throws(()=>parseLog(invalid));
  }
  const partial=parseLog(raw+'{"unfinished":',true);
  assert.equal(partial.trailingBytes,14);
  assert.deepEqual(partial.events,seq);
  assert.throws(()=>analyze(seq,windowPlan('official'),'invalid-identity',true));
});

test('R579,R581: a timing file is created exclusively and a changed source manifest cannot be published',async t=>{
  const {createWriter,compareSource}=await import('../scripts/receipt-windows.ts');
  const {readFile,mkdtemp,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const dir=await mkdtemp(join(tmpdir(),'receipt-windows-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const target=join(dir,'sample.ndjson');
  const writer=await createWriter(target);
  try{
    await writer.emit({tag:'header'});
    await assert.rejects(createWriter(target),{code:'EEXIST'});
    assert.equal(await readFile(target,'utf8'),links([{tag:'header'}]));
  }finally{await writer.close()}
  assert.throws(()=>compareSource('{"modified":true}\n',{a:1}));
  assert.throws(()=>compareSource('{"a":1}',{a:1}));
  assert.doesNotThrow(()=>compareSource('{"a":1}\n',{a:1}));
});
