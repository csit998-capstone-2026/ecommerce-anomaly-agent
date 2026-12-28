import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {start} from './operator-service.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';

for(const lane of ['job','direct'])for(const ending of ['return','reject']){
  test('R126/R127: a real '+lane+' tool timeout holds the slot until late '+ending,async t=>{
    const gate=Promise.withResolvers<void>();
    t.after(()=>gate.resolve());
    let started=0,observed:AbortSignal|undefined;
    const {base,call,submit,example,finished}=await start(t,{
      runTimeoutMs:6000,queueTimeoutMs:15000,maxConcurrent:1,
      diagnose:(c,a,o)=>diagnoseWithTools(c,a,{...o,toolTimeoutMs:30}),
      snapshotProvider:(d,v)=>{
        const tools=createSnapshotReadTools(d,v);
        const index=tools.routing!.routes.find(r=>r.kind==='index')!;
        const raw=index.adapter.queryMetric;
        index.adapter.queryMetric=(metric,signal)=>{
          if(metric!=='units_sold'||++started>1)return raw(metric,signal);
          observed=signal;
          return gate.promise.then(()=>{
            if(ending==='reject')throw Error('private-error');
            return raw(metric);
          });
        };
        return tools;
      },
    });
    if(lane==='job'){
      const result=await finished((await submit('first')).data.statusUrl);
      assert.equal(result.status,'failed');
      assert.equal(result.failureCode,'tool_deadline');
      assert.match(result.error,/读取超时/);
      assert.ok(!result.report);
      assert.equal((await submit('first')).data.runId,result.runId);
    }else{
      const direct=await call('/api/diagnose-dataset',example);
      assert.equal(direct.status,504);
      assert.equal(direct.data.code,'TOOL_DEADLINE');
    }
    assert.equal(observed?.aborted,true);
    const before=(await call('/api/operations')).data;
    assert.equal(before.adapters.active,1);
    assert.equal(before.capacity.occupied,1);
    assert.equal(before.capacity.draining,1);
    assert.equal(before.adapters.physical.draining,1);
    assert.equal(before.adapters.physical.timeouts,1);
    assert.equal(before[lane==='direct'?'direct':'counts'].timedOut,1);
    const rejected=await call('/api/diagnose-dataset',example);
    assert.equal(rejected.status,429);
    assert.equal(rejected.headers.get('retry-after'),'1');
    const next=await submit('next');
    assert.equal((await call(next.data.statusUrl)).data.status,'queued');
    assert.equal(started,1);
    if(lane==='job'&&ending==='return'){
      const browser=await chromium.launch();
      t.after(()=>browser.close());
      const p=await browser.newPage({viewport:{width:365,height:760}});
      p.setDefaultTimeout(5000);
      await p.goto(base+'/#workbench');
      await p.click('#operations>summary');
      await p.locator('#operations-tools').filter({hasText:/访客/}).waitFor();
      await p.click('#operations-tools summary');
      assert.match(await p.innerText('#operations-advice'),/退出.*近期任务/s);
      assert.match(await p.innerText('#operations-load'),/1 个.*退出/);
      assert.match(await p.innerText('#operations-tools'),/在途 1 次.*等待退出 1 次/);
      assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
    }
    gate.resolve();
    const report=await finished(next.data.statusUrl);
    assert.equal(report.status,'completed');
    assert.equal(started,2);
    const after=(await call('/api/operations')).data;
    assert.equal(after.adapters.metrics.units_sold.aborted,1);
    assert.equal(after.adapters.metrics.units_sold.succeeded,1);
    assert.equal(after.adapters.active,0);
    assert.equal(after.adapters.physical.draining,0);
    assert.equal(after.adapters.physical.deferred,1);
    assert.equal(after.integrity.verified-before.integrity.verified,report.report.queriedMetrics.length);
    assert.equal(after.capacity.occupied,0);
    assert.equal(after.capacity.peak,1);
    assert.doesNotMatch(JSON.stringify(after),/private-error/);
  });
}
