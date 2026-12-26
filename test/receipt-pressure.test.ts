import test from 'node:test';
import assert from 'node:assert/strict';
import {requestKey,closeRequest,releaseRequest,capacityRefusal} from '../web/receipts.js';
const denied={status:429,code:'KEY_CAPACITY',retryAfter:42,requestId:'10000000-2222-3333-4444-555555555555'};

test('R82: free an unequivocally denied new request but keep ambiguous, concurrent and retried keys',()=>{
  const version='3'.repeat(64);
  const first=requestKey(version);
  assert.match(capacityRefusal(denied,version,first)!,/保护.*42 秒/);
  releaseRequest(version,first);
  const second=requestKey(version);
  assert.notEqual(first,second);
  const another=requestKey(version);
  assert.equal(another,second);
  releaseRequest(version,another);
  assert.match(capacityRefusal(denied,version,second)!,/核对/);
  releaseRequest(version,second);
  assert.equal(requestKey(version),second);
  closeRequest(version,second);
  for(const ambiguous of [{...denied,requestId:undefined},{...denied,code:undefined},{...denied,status:503}]){
    const key=requestKey(version);
    capacityRefusal(ambiguous,version,key);
    releaseRequest(version,key);
    assert.equal(requestKey(version),key);
    closeRequest(version,key);
  }
});
test('R82: a late refusal for an old attempt never clears a newer pending version',()=>{
  const version='b'.repeat(64),a=requestKey(version);
  closeRequest(version,a);
  const b=requestKey(version);
  capacityRefusal(denied,version,a);
  releaseRequest(version,a);
  assert.equal(requestKey(version),b);
  closeRequest(version,b);
});
