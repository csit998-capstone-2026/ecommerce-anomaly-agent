import test from 'node:test';
import assert from 'node:assert/strict';
import {start} from './operator-service.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';

test('R59-R62: a mismatched recommendation is unavailable over every public route',async t=>{
  const {submit,finished,call,example}=await start(t,{diagnose:async(...args)=>{
    const report=await diagnoseWithTools(...args);
    report.recommendation='incorrect-action-should-not-escape';
    return report;
  }});
  const job=(await submit('suggestion')).data;
  const result=await finished(job.statusUrl);
  assert.equal(result.status,'failed');
  assert.equal(result.failureCode,'inconsistent');
  const direct=await call('/api/diagnose-dataset',example);
  assert.equal(direct.status,500);
  assert.equal(direct.data.code,'INCONSISTENT_REPORT');
  const file=await call(job.statusUrl+'/report');
  const note=await call(job.statusUrl+'/brief');
  const chat=await call('/api/assistant/messages',{runId:job.runId,message:'有什么建议'});
  assert.deepEqual([file.status,note.status,chat.status],[409,409,409]);
  assert.doesNotMatch(JSON.stringify([result,direct.data,file.data,note.data,chat.data]),/incorrect-action/);
});
