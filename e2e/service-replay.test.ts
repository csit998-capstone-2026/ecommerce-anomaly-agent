import assert from 'node:assert/strict';
import {test} from 'node:test';
import {freshReports} from '../scripts/service-replay.ts';

test('R408: independently open each installed input, retest a fresh service and keep only ordinal, report digest and count',async()=>{
  const methods:string[]=[],seen=new Set<string>();
  const data=await freshReports(async(url,options)=>{
    const path=new URL(String(url)).pathname;
    methods.push(path);
    if(path.startsWith('/api/datasets/')&&options?.method==='GET')seen.add(path);
    return fetch(url,options);
  });
  assert.equal(data.length,13);assert.equal(seen.size,13);
  assert.equal(methods.filter(x=>x==='/api/diagnose-dataset').length,13);
  assert.equal(methods.filter(x=>x==='/api/runs').length,13);
  assert.equal(methods.filter(x=>x.endsWith('/report')).length,13);
  for(const [index,row] of data.entries()){
    assert.deepEqual(Object.keys(row).sort(),['reads','report','source']);
    assert.equal(row.source,index);
    assert.match(row.report,/^[a-f0-9]{64}$/);
    assert.ok(row.reads>=2&&row.reads<=6);
  }
});
test('R408: refuse a valid-looking receipt URL for a different job and stale direct results',async()=>{
  for(const fault of ['path','report','key']){
    let tested=false;
    await assert.rejects(freshReports(async(url,options)=>{
      const result=await fetch(url,options);
      if(!String(url).endsWith(fault==='path'?'/api/runs':'/api/diagnose-dataset'))return result;
      const data=await result.json();
      if(fault==='path')data.statusUrl='/api/runs/run-aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
      else if(fault==='key')data.inputVersion='0'.repeat(64);
      else data.report.salesSummary=null;
      tested=true;
      return Response.json(data,{headers:result.headers,status:result.status});
    }));
    assert.ok(tested);
  }
});
