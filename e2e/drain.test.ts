import {test} from 'node:test';
import {once} from 'node:events';
import {request} from 'node:http';
import assert from 'node:assert/strict';
import {createAppServer} from '../src/server.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

for(const mode of ['grace','cutoff']){
  test('R134: HTTP close gives the outstanding request a terminal response at '+mode,async t=>{
    const gate=Promise.withResolvers<void>();
    const started=Promise.withResolvers<void>();
    let signal:AbortSignal|undefined;
    const server=createAppServer({diagnose:async(c,a,o)=>{
      signal=o?.signal;started.resolve();await gate.promise;return diagnoseWithTools(c,a,o);
    }});
    t.after(()=>{gate.resolve();server.closeAllConnections();if(server.listening)server.close()});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const address=server.address();
    assert.ok(address&&typeof address==='object');
    assert.throws(()=>server.shutdown(-1),RangeError);
    assert.equal(server.listening,true);
    const base='http://127.0.0.1:'+address.port;
    const body=await (await fetch(base+'/api/datasets/samples/02')).text();
    const response=fetch(base+'/api/diagnose-dataset',{method:'POST',headers:{'content-type':'application/json'},
      body,signal:AbortSignal.timeout(5000)});
    await started.promise;
    const closure=server.shutdown(mode==='grace'?2000:15);
    assert.equal(server.shutdown(),closure);
    assert.equal(server.listening,false);
    if(mode==='grace')gate.resolve();
    const reply=await response;
    const payload=await reply.json();
    assert.equal(reply.headers.get('connection'),'close');
    const snapshot=await closure;
    if(mode==='grace'){
      assert.equal(reply.status,200);assert.ok(payload.report.verification);
      assert.equal(snapshot.drained,true);
      assert.equal(signal?.aborted,false);
    }else{
      assert.equal(reply.status,503);assert.equal(payload.code,'SHUTDOWN');
      assert.equal(snapshot.drained,false);
      assert.equal(snapshot.pendingTasks,1);
      assert.equal(signal?.aborted,true);
      gate.resolve();
    }
  });
}
test('R134: a partial upload cannot keep a stopping server alive', {timeout:6000},async t=>{
  const server=createAppServer();
  t.after(()=>{server.closeAllConnections();if(server.listening)server.close()});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  assert.ok(address&&typeof address==='object');
  const base='http://127.0.0.1:'+address.port;
  const pending=request(base+'/api/runs',{method:'POST',headers:{'content-type':'application/json','content-length':'123'}});
  pending.on('error',()=>{});
  t.after(()=>pending.destroy());
  const end=new Promise<void>(resolve=>pending.once('close',resolve));
  pending.write('{');
  for(let i=0;i<100;i++){
    const ops=await (await fetch(base+'/api/operations')).json();
    if(ops.ingress.active===1)break;
    assert.ok(i<99,'expected an active body reader');
  }
  const result=await server.shutdown(10);
  assert.deepEqual(result,{drained:false,pendingTasks:0,pendingReads:0,pendingUploads:1});
  await end;
  assert.equal(server.listening,false);
});
