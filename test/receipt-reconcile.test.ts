import test from 'node:test';
import assert from 'node:assert/strict';
import {claimRequest,closeRequest,releaseRequest,pendingReceipt,progressed,lookupReminder} from '../web/receipts.js';
const version='b'.repeat(64);
test('R545,R557: concurrent clicks are excluded and a stale completion cannot clear a replacement key',()=>{
  const claim=claimRequest(version);
  assert.equal(claim.mode,'new');
  assert.equal(claimRequest(version).mode,'busy');
  releaseRequest(version,claim.key);
  const second=claimRequest(version);
  assert.deepEqual(second,{mode:'recover',key:claim.key});
  assert.equal(claimRequest(version).mode,'busy');
  closeRequest(version,claim.key);
  const fresh=claimRequest(version);
  assert.notEqual(fresh.key,claim.key);
  releaseRequest(version,fresh.key);
  closeRequest(version,claim.key);
  assert.ok(pendingReceipt(version));
  closeRequest(version,fresh.key);
});
test('R548: only forward transitions can bridge two reads of one task',()=>{
  const states=['queued','running','completed','cancelled','failed','unknown','constructor'];
  for(const before of states)for(const after of states){
    const possible=states.slice(0,5).includes(after)&&(before==='queued'||before===after||before==='running'&&after!=='queued');
    assert.equal(progressed(before,after),possible,before+' -> '+after);
  }
});
test('R549: the receipt operation transmits just the intended version, stops on a different type, key, version or shape',async()=>{
  const core={runId:'run-432cc757-8495-4556-8e01-b49bba19fb4f',intentVersion:version,inputVersion:version,kind:'diagnosis',status:'completed'};
  for(const fault of [{runId:'run-x'},{intentVersion:'d'.repeat(64)},{kind:'supplement'},{inputVersion:'e'.repeat(64)},{status:'broken'},{report:{}}]){
    let calls=0;
    await assert.rejects(()=>lookupReminder(async(path:string,options:any)=>{
      calls++;
      assert.equal(path,'/api/runs/receipt');assert.equal(options.headers['Idempotency-Key'],'abc');
      assert.deepEqual(JSON.parse(options.body),{intentVersion:version});
      return {...core,...fault};
    },version,'abc',version));
    assert.equal(calls,1);
  }
});

test('R563: same-version reuse must match the policy, status and sharing confirmation in the response',async()=>{
  const {matchesAdmission}=await import('../web/runtime-ui.js');
  const id='run-584cca72-f218-4d04-8001-c2928d0c9a25';
  const scope={skuId:'a',storeId:'s',caseId:'c'};
  const ack={...scope,inputVersion:version,runId:id,statusUrl:'/api/runs/'+id,status:'queued',replayed:false};
  assert.ok(matchesAdmission(ack,scope,version));
  const active={...ack,reuse:'active',shared:true};
  assert.ok(matchesAdmission(active,scope,version,'reuse'));
  const report={...active,reuse:'report',status:'completed'};
  assert.ok(matchesAdmission(report,scope,version,'reuse'));
  for(const wrong of [active,report])assert.equal(matchesAdmission(wrong,scope,version,'fresh'),false);
  for(const patch of [{status:'failed'},{reuse:'report'},{shared:false},{replayed:'false'},{reuse:'unknown'}]){
    assert.equal(matchesAdmission({...active,...patch},scope,version,'reuse'),false);
  }
});
