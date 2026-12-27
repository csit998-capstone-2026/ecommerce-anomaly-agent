import assert from 'node:assert/strict';
import {test} from 'node:test';
import {startWave,checkTiming,mature} from '../scripts/soak-clock.ts';

test('R202: early wake is followed by just the missing time, checked on both clocks',async()=>{
  let at=100000,tick=0;
  const waits:number[]=[];
  const fake={wall:()=>at,mono:()=>tick,async sleep(ms:number){
    waits.push(ms);
    at+=ms-(waits.length===1?16:0);tick+=ms;
  }};
  const start=await startWave(undefined,30000,fake);
  assert.deepEqual(waits,[]);
  const next=await startWave(start,30000,fake);
  assert.deepEqual(waits,[30000,16]);
  assert.equal(next.at,130000);
  assert.equal(next.tick,30016);
  assert.equal(next.rechecks,1);
  at+=31000;tick+=29000;
  const after=await startWave(next,30000,fake);
  assert.equal(waits.at(-1),1000);
  assert.equal(after.tick,60016);
  at+=300000;tick+=300000;
  await startWave(after,30000,fake);
  assert.equal(waits.length,3);
});
test('R203: bounded checks when time goes backwards or stops and both clocks must clear the retention window',async()=>{
  const first={at:1000000,tick:5000,rechecks:0};
  let waits=0;
  const clock={mono:()=>5000,wall:()=>1000000,async sleep(){waits++}};
  await assert.rejects(startWave(first,30000,{...clock,wall:()=>0}));
  await assert.rejects(startWave(first,30000,{...clock,mono:()=>4999}));
  assert.equal(waits,0);
  await assert.rejects(startWave(first,30000,clock));
  assert.ok(waits>0&&waits<=16);
  assert.equal(mature(first,{at:1601000,tick:605499},600000),false);
  assert.equal(mature(first,{at:1600499,tick:605501},600000),false);
  assert.equal(mature(first,{at:1600500,tick:605500},600000),true);
});
test('R204: verify clock intervals, ageing, monotonic non-overlap and continuity independently of the counts',()=>{
  const r=[0,1,2].map(i=>({at:30000*i,end:30000*i+200,tick:30000*i,endTick:30000*i+200,
    rechecks:i,renew:false,renewAge:0,renewTickAge:0,waveMs:55}));
  const timing=checkTiming(r,30000);
  assert.equal(timing.rechecks,3);
  assert.equal(timing.minMonotonicGapMs,30000);
  assert.equal(timing.longGaps,0);
  for(const edit of [{tick:29999},{at:29989},{endTick:30030},{rechecks:-1},{endTick:60001},
    {tick:NaN},{renew:true,renewAge:610000,renewTickAge:2000},{renewTickAge:undefined}]){
    assert.throws(()=>checkTiming([r[0],{...r[1],...edit},r[2]],30000));
  }
  assert.equal(checkTiming([r[0],{...r[1],at:80000,end:80200}],30000).longGaps,1);
});
