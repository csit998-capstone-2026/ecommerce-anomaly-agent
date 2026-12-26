import assert from 'node:assert/strict';
import {test} from 'node:test';
import {operationsChange,validOperations} from '../web/runtime-ui.js';

const one={
  startedAt:'2026-12-20T00:00:00Z',
  counts:{accepted:25,revisions:1,completed:16,cancelled:3,failed:4,timedOut:2,replayed:120,rejected:1,evictions:5},
  capacity:{occupied:2,maxConcurrent:2,running:1,queued:1,draining:1,retained:20,maxRecords:20},
  direct:{accepted:5,completed:4,failed:1,active:0},
  keys:{retained:17,protected:4,limit:48,available:27},
  http:{counts:{total:220,active:2,responded:201,rejected:11,failed:4,disconnected:2}},
};
test('R85: physical occupancy, HTTP responses, reservation and terminal totals must balance simultaneously',()=>{
  assert.equal(validOperations(one),true);
  for(const changed of [null,{}, {...one,counts:{...one.counts,accepted:26}},
    {...one,startedAt:'invalid'}, {...one,counts:{...one.counts,completed:13,failed:7.5,cancelled:2.5}},
    {...one,keys:{...one.keys,available:26}}, {...one,capacity:{...one.capacity,maxConcurrent:1}},
    {...one,capacity:{...one.capacity,occupied:1}}, {...one,direct:{...one.direct,active:1}},
    {...one,http:{counts:{...one.http.counts,active:1}}}]){
    assert.equal(validOperations(changed),false);
  }
});
test('R129: do not display a caption at odds with adapter, job or metric totals',()=>{
  const physical={perTask:2,peak:3,blocked:1,deferred:1,draining:1,timeouts:1};
  const oneMetric={calls:7,succeeded:3,errors:1,aborted:1,active:2};
  const adapters={calls:7,active:2,physical,metrics:{price:oneMetric},routes:{index:4,scan:2,adapter:1}};
  assert.equal(validOperations({...one,adapters}),true);
  for(const change of [{active:3},{physical:{...physical,draining:3}},{physical:{...physical,peak:5}},
    {physical:{...physical,deferred:-1}},{calls:8},{metrics:{price:{...oneMetric,aborted:2}}},
    {routes:{index:7,scan:1,adapter:0}}]){
    assert.equal(validOperations({...one,adapters:{...adapters,...change}}),false);
  }
});
test('R85: only report completed deltas from comparable snapshots, including recovery after restart',()=>{
  assert.match(operationsChange(null,one),/首次/);
  const b=structuredClone(one);
  b.counts.completed+=3;b.counts.replayed+=1;b.counts.cancelled+=1;b.counts.evictions+=4;b.counts.accepted+=4;
  const text=operationsChange(one,b);
  assert.match(text,/完成 3.*取消 1.*复用 1/);
  assert.match(operationsChange(one,{...b,startedAt:'2026-12-23T12:00:00Z'}),/重启|重新启动/);
  assert.throws(()=>operationsChange(b,one));
});
