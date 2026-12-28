import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {buildDashboard} from '../src/server.ts';
import {createRunStore} from '../src/runtime/run-store.ts';
import {makeFixture} from '../src/data/fixtures.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

const input=()=>{
  const {diagnosisCase,observations}=makeFixture('stockout',1);
  return {diagnosisCase,observations,synthetic:true};
};
// Block the thread deliberately. Timers cannot preempt a synchronous adapter.
const hold=()=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,55);
async function done(store:ReturnType<typeof createRunStore>,id:string){
  for(let i=0;i<300;i++){
    const record=store.get(id)!;
    if(record.finishedAt)return record;
    await sleep(5);
  }
  throw Error('Terminal state not reached');
}

for(const mode of ['exception','invalid','trace','late-view']){
  test('R49-R50: blocked event loop still gives a single deadline for '+mode,async()=>{
    let late:AbortSignal|undefined;
    const store=createRunStore(mode!=='late-view'?buildDashboard:report=>{
      const view=buildDashboard(report);
      hold();
      return view;
    },{runTimeoutMs:30,diagnose:async(c,tools,o)=>{
      late=o?.signal;
      if(mode==='late-view')return diagnoseWithTools(c,tools,o);
      hold();
      if(mode==='exception')throw Error('late exception');
      if(mode==='invalid')return {} as any;
      o?.onTrace?.({kind:'schedule',step:1,detail:'after blocked step'});
      return diagnoseWithTools(c,tools,o);
    }});
    try{
      const submission=store.submit(input(),'late');
      const task=await done(store,submission.runId);
      assert.equal(task.failureCode,'deadline');
      assert.equal(task.status,'failed');
      assert.ok(!task.report&&!task.dashboard&&!task.supplementPlan);
      assert.equal(late?.aborted,true);
      const copy=store.submit(input(),'late');
      assert.equal(copy.runId,task.runId);
      assert.equal(copy.status,'failed');
      assert.throws(()=>store.cancel(task.runId),{status:409});
      const stats=store.operations();
      assert.equal(stats.counts.timedOut,1);
      assert.equal(stats.counts.failed,1);
      assert.equal(stats.counts.completed,0);
      assert.equal(stats.latency.run.samples,1);
      if(mode!=='late-view')assert.equal(stats.adapters.calls,0);
    }finally{store.stop()}
  });
}

test('R50: a blocked one-shot adapter stops before additional reads when it yields to an Agent checkpoint',async()=>{
  const store=createRunStore(buildDashboard,{runTimeoutMs:30,diagnose:async(c,tools,o)=>{
    hold();o?.onTrace?.({kind:'schedule',step:1,detail:'late'});
    return diagnoseWithTools(c,tools,o);
  }});
  try{
    await assert.rejects(store.diagnoseNow(input()),{status:504,code:'DEADLINE'});
    assert.equal(store.operations().adapters.calls,0);
    assert.equal(store.operations().direct.timedOut,1);
    assert.equal(store.operations().direct.failed,1);
    // The rejection is logical. The task may still own a slot until its finally runs.
    const settling=store.operations().capacity;
    assert.equal(settling.occupied,settling.draining);
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.equal(store.operations().capacity.occupied,0);
  }finally{store.stop()}
});

test('R51: an earlier pending event can cancel a queued job before a chain of synchronous completions',async()=>{
  const called:string[]=[];
  const store=createRunStore(buildDashboard,{maxConcurrent:1,diagnose:async(...args)=>{
    called.push('started');
    return diagnoseWithTools(...args);
  }});
  try{
    const jobs=Array.from({length:8},(_,i)=>store.submit(input(),'fifo-'+i));
    await new Promise<void>((resolve,reject)=>setImmediate(()=>{
      try{
        assert.ok(called.length<=1,'background work must not empty the queue before pending I/O');
        const pending=store.get(jobs[7].runId)!;
        assert.equal(pending.status,'queued');
        store.cancel(jobs[7].runId);
        resolve();
      }catch(error){reject(error)}
    }));
    await done(store,jobs[6].runId);
    const stats=store.operations();
    assert.equal(stats.counts.accepted,8);
    assert.equal(stats.counts.cancelled,1);
    assert.equal(stats.counts.completed,7);
    assert.equal(stats.capacity.peak,1);
    assert.equal(called.length,7);
  }finally{store.stop()}
});
