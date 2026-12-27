import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createAppServer} from '../src/server.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {diagnoseWithTools,type AgentTraceEvent} from '../src/agent/diagnose.ts';
import {register,provider,type Read} from './chain/plan.ts';
import {saveOnce} from './market-study.ts';

const root=new URL('../',import.meta.url);
const archived=new URL('eval/archive/before-barrier.json',root);
const output=new URL('eval/results/barrier-study.json',root);
const oldSource='ede6df155b4cc948ef6c161bbeb359fac89dae1d3507db2b62620fe414e65083';
const files=['specs/002-operator-reliability/stop-after-rejection.md','scripts/barrier-study.ts',
  'scripts/chain/plan.ts','scripts/market/generate.ts','e2e/read-barrier.test.ts'];
async function measure(){
  const source=(await sourceSnapshot()).sourceSha256;
  const inputs=await register();
  const stamp=Object.fromEntries(await Promise.all(files.map(async file=>
    [file,hash('sha256',await readFile(new URL(file,root)))])));
  const rows=[],trace:AgentTraceEvent[]=[];
  const samples:ReturnType<typeof provider>[]=[];
  const server=createAppServer({
    snapshotProvider(data,version){
      const p=provider(data,version,{mode:'blocked',focus:['units_sold'],paired:false},'local');
      samples.push(p);return p.tools;
    },
    diagnose(scope,tools,options){
      return diagnoseWithTools(scope,tools,{...options,onTrace:event=>{trace.push(event);options?.onTrace?.(event)}});
    },
  });
  server.listen(0,'127.0.0.1');
  try{
    await once(server,'listening');
    const addr=server.address();assert.ok(addr&&typeof addr==='object');
    const api=async(path:string,status:number,body?:object)=>{
      const r=await fetch('http://127.0.0.1:'+addr.port+path,{method:body?'POST':'GET',body:JSON.stringify(body),
        headers:{'content-type':'application/json'},redirect:'error',signal:AbortSignal.timeout(8000)});
      const res=await r.json();assert.equal(r.status,status);return res;
    };
    for(const {input} of inputs)for(const kind of ['direct','job'] as const){
      const id=input.diagnosisCase.caseId;
      if(kind==='direct'){
        const r=await api('/api/diagnose-dataset',500,input);
        assert.equal(r.code,'INCONSISTENT_REPORT');assert.ok(!r.report);
      }else{
        const {statusUrl}=await api('/api/runs',202,input);
        let r=await api(statusUrl,200);
        for(let k=0;!['failed','completed'].includes(r.status)&&k<100;k++){
          await delay(10);r=await api(statusUrl,200);
        }
        assert.equal(r.failureCode,'inconsistent');assert.equal(r.integrity.unresolved,1);
        assert.ok(!r.report&&!r.dashboard);
        await api(statusUrl+'/report',409);
      }
      assert.equal(samples.length,1);
      const sample=samples.pop()!;
      const calls:Read[]=sample.events;
      assert.equal(sample.forbidden,0);
      assert.deepEqual(calls.filter(x=>x.damaged).map(x=>x.metric),['units_sold']);
      const approvals=trace.filter(e=>e.decision==='request_approval').length;
      const ranks=trace.filter(e=>e.kind==='rank').length;
      const queries=calls.map(x=>x.metric);
      rows.push({kind,id,inputVersion:versionOf(input),queries,approvals,ranks});
      trace.length=0;
    }
    const ops=await api('/api/operations',200);
    assert.equal(ops.integrity.rejected,78);
    assert.equal(ops.integrity.recovered,0);
    assert.equal(ops.adapters.calls,rows.reduce((n,r)=>n+r.queries.length,0));
    assert.equal(ops.counts.failed,39);assert.equal(ops.counts.completed,0);
    assert.equal(source,(await sourceSnapshot()).sourceSha256);
    return {source,stamp,rows};
  }finally{await server.shutdown()}
}

async function main(){
  const mode=process.argv[2];
  assert.ok(['--before','--record','--check'].includes(mode!)&&process.argv.length===3);
  const data=await measure();
  if(mode==='--before'){
    assert.equal(data.source,oldSource);
    await saveOnce(archived,data);
  }else{
    const initial=JSON.parse(await readFile(archived,'utf8'));
    assert.equal(initial.source,oldSource);assert.notEqual(data.source,initial.source);
    assert.deepEqual(data.stamp,initial.stamp);
    assert.equal(initial.rows.length,data.rows.length);
    for(const [i,r] of data.rows.entries()){
      const previous=initial.rows[i];
      assert.deepEqual([previous.id,previous.kind,previous.inputVersion],[r.id,r.kind,r.inputVersion]);
      assert.deepEqual(r.queries,['units_sold','visitors']);
      assert.equal(r.approvals,1);assert.equal(r.ranks,0);
    }
    if(mode==='--check')assert.deepEqual(JSON.parse(await readFile(output,'utf8')),data);
    else await saveOnce(output,data);
  }
  for(const k of ['direct','job']){
    const rows=data.rows.filter(r=>r.kind===k);
    console.log(k,rows.length,'reads',rows.reduce((s,r)=>s+r.queries.length,0),
      'approvals',rows.reduce((s,r)=>s+r.approvals,0),'ranks',rows.reduce((s,r)=>s+r.ranks,0));
  }
}
if(import.meta.main)await main();
