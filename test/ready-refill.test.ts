import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import { executeTaskGraph, type ExecutableTask } from '../src/agent/task-executor.ts';

const node=(id:string,dependsOn:string[],run:ExecutableTask['run'],cost=1):ExecutableTask=>
  ({id,dependsOn,run,anomalySeverity:.5,estimatedCost:cost});

test('M2: refill frees a slot without waiting for the other branch, join waits for both',async()=>{
  for(const dispatch of ['batch','refill'] as const){
    const gate=Promise.withResolvers<void>();
    const started:string[]=[];
    const graph=executeTaskGraph([
      node('inventory',[],async()=>{started.push('inventory');await gate.promise;return 4;}),
      node('sales',[],()=>{started.push('sales');return 2;}),
      node('profile',['sales'],m=>{started.push('profile');return Number(m.get('sales'))*3;}),
      node('join',['profile','inventory'],m=>{started.push('join');return Number(m.get('inventory'))+Number(m.get('profile'));}),
    ],{maxParallel:2,dispatch});
    await tick();
    try{
      assert.equal(started.includes('profile'),dispatch==='refill');
      assert.ok(!started.includes('join'));
    }finally{gate.resolve();}
    assert.equal((await graph).results.get('join'),10);
  }
});
test('M2: critical path length takes precedence over shorter tasks with more descendants',async()=>{
  const order:string[]=[];
  const tasks=[node('wide',[],()=>order.push('wide')),
    node('wide-child-1',['wide'],()=>0),node('wide-child-2',['wide'],()=>0),
    node('long',[],()=>order.push('long')),node('slow',['long'],()=>0,30)];
  await executeTaskGraph(tasks,{maxParallel:1,priority:'critical'});
  assert.equal(order[0],'long');
  await assert.rejects(executeTaskGraph(tasks,{maxParallel:2,priority:'bad' as any}));
});
test('M2: failed group drains before a single repair, never reissues a running sibling',async()=>{
  const gate=Promise.withResolvers<void>();let attempts=0;
  const graph=executeTaskGraph([
    node('fast',[],()=>{if(++attempts===1)throw Error('first');return 2}),
    node('slow',[],async()=>{await gate.promise;return 1}),
    node('last',['fast','slow'],m=>[...m.values()].sort())
  ],{maxParallel:2});
  await tick();
  assert.equal(attempts,1);gate.resolve();
  const r=await graph;
  assert.equal(r.repairRounds,1);assert.deepEqual(r.results.get('last'),[1,2]);
  assert.deepEqual(r.events.find(e=>e.kind==='repair')?.preservedTaskIds,['slow']);
});
test('M2: filters ready nodes under bounded parallelism and isolates task result maps',async()=>{
  let active=0,peak=0;
  const tasks=Array.from({length:20},(_,i)=>node('n'+i,i<5?[]:['n'+(i-5)],async m=>{
    active++;peak=Math.max(peak,active);
    if(i>=5)assert.equal(m.get('n'+(i-5)),i-5);
    (m as Map<string,unknown>).clear();await tick();active--;
    return i;
  }));
  const out=await executeTaskGraph(tasks,{maxParallel:3,priority:'fifo'});
  assert.equal(peak,3);assert.equal(out.results.size,20);
});
test('M2: stop signal prevents dependent work and suppresses repair',async()=>{
  const abort=new AbortController();let calls=0;
  const tasks=[node('source',[],()=>{abort.abort();return 1}),
    node('next',['source'],()=>calls++)];
  await assert.rejects(executeTaskGraph(tasks,{maxParallel:2,signal:abort.signal}),{name:'AbortError'});
  assert.equal(calls,0);
});
