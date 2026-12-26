import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stableReplay} from '../scripts/endurance.ts';

test('R152: validate each run and compare every other response field, including new fields',()=>{
  const v='ab'.repeat(32);
  const report={runId:'job-A',inputVersion:v,recommendation:'real',ranking:[{cause:'none'}],completion:null};
  const answer={runId:'job-A',inputVersion:v,answer:'read',referenceIds:['ev1'],suggestions:['next']};
  const ref=stableReplay('job-A',v,report,answer);
  assert.match(ref,/^[0-9a-f]{64}$/);
  assert.equal(ref,stableReplay('job-B',v,{...report,runId:'job-B'},{...answer,runId:'job-B'}));
  for(const change of [{inputVersion:'else'},{runId:'other'},{runId:undefined},{inputVersion:undefined}]){
    assert.throws(()=>stableReplay('job-A',v,{...report,...change},answer));
    assert.throws(()=>stableReplay('job-A',v,report,{...answer,...change}));
  }
  for(const change of [{answer:'late'},{referenceIds:['ev2']},{suggestions:[]},{other:1}])
    assert.notEqual(ref,stableReplay('job-A',v,report,{...answer,...change}));
  for(const change of [{recommendation:'changed'},{ranking:[{cause:'different'}]},{completion:{next:'2020-10-10'}},{other:2}])
    assert.notEqual(ref,stableReplay('job-A',v,{...report,...change},answer));
});
