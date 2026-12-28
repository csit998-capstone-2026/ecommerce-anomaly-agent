import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {createAppServer} from '../../src/server.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import type {BusinessDataset} from '../../src/data/json-tools.ts';
import type {Patch} from './cases.ts';

export const questions=['本次的证据有哪些？','还缺哪些数据？'];
export async function createReviewService(){
  const server=createAppServer();
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr==='object');
  const base='http://127.0.0.1:'+addr.port;
  const ids=new Set<string>(),jobs=new Set<string>();
  let requests=0,reads=0,repairs=0,revisions=0;
  async function call(route:string,body?:unknown,headers:Record<string,string>={},status=200){
    const r=await fetch(base+route,{method:body===undefined?'GET':'POST',
      body:JSON.stringify(body),headers:{'Content-Type':'application/json',...headers},
      signal:AbortSignal.timeout(15000),redirect:'error'});
    const id=r.headers.get('x-request-id'),data=await r.json();
    assert.ok(id&&!ids.has(id));ids.add(id);
    if(route!=='/api/operations')requests++;
    assert.equal(r.status,status,route+' HTTP '+r.status+' '+(data.code??''));
    return data;
  }
  async function complete(ticket:any){
    const {runId,inputVersion,statusUrl:url}=ticket;
    assert.equal(url,'/api/runs/'+runId);assert.ok(!jobs.has(runId));jobs.add(runId);
    let job=await call(url);
    for(let i=0;i<500&&['queued','running'].includes(job.status);i++){await delay(10);job=await call(url)}
    assert.deepEqual([job.status,job.inputVersion,job.runId,job.integrity.unresolved],['completed',inputVersion,runId,0]);
    const r=await call(url+'/report');
    assert.deepEqual(job.report,r);
    assert.deepEqual([r.runId,r.inputVersion,r.queriedMetrics.length,r.repairRounds,r.tokenAccounting],
      [runId,inputVersion,job.progress.reads,job.progress.repairs,'heuristic']);
    reads+=job.progress.reads;repairs+=job.progress.repairs;
    return job;
  }
  async function check(){
    const {counts:c,capacity:k,adapters:a,receipts,http:{counts:q}}=await call('/api/operations');
    assert.deepEqual([c.accepted,c.completed,c.revisions,c.reads,c.repairs,a.calls],
      [jobs.size,jobs.size,revisions,reads,repairs,reads]);
    assert.deepEqual([c.preconditionFailed,c.replayed,c.conflicts,receipts.found],
      [revisions,2*revisions,revisions,revisions]);
    assert.equal(k.queued+k.running+k.draining+a.active+c.cancelled+c.failed+c.timedOut+c.rejected,0);
    assert.deepEqual(q,{total:requests,responded:requests-revisions*2,rejected:revisions*2,
      active:0,failed:0,disconnected:0});
    return {completed:jobs.size,revisions,reads,repairs,preconditionFailed:c.preconditionFailed,
      replayed:c.replayed,conflicts:c.conflicts,receipts:receipts.found};
  }
  return {
    check,
    async dataset(id:string):Promise<BusinessDataset>{
      assert.match(id,/^\d{5}[A-Z]{0,2}$/);
      const input=await call('/api/datasets/uci/'+id);
      assert.equal(input.diagnosisCase.skuId,id);return input;
    },
    async diagnose(input:BusinessDataset){
      const v=versionOf(input);
      const ticket=await call('/api/runs',input,{'Idempotency-Key':randomUUID(),'X-Input-Version':v},202);
      assert.deepEqual([ticket.replayed,ticket.inputVersion],[false,v]);
      return complete(ticket);
    },
    async amend(parent:any,patch:Patch){
      const url='/api/runs/'+parent.runId,path=url+'/supplements';
      const scope={'X-Input-Version':parent.inputVersion};
      const before=await check();
      const preview=await call(path+'/preview',patch,scope);
      assert.deepEqual(await check(),before);
      assert.notEqual(preview.inputVersion,parent.inputVersion);
      const key=randomUUID();
      const headers={...scope,'X-Revision-Version':preview.inputVersion,'Idempotency-Key':key};
      const obsolete=await call(path,patch,{...headers,'X-Revision-Version':parent.inputVersion},412);
      assert.equal(obsolete.code,'REVISION_CHANGED');
      const copies=await Promise.all([1,2,3].map(()=>call(path,patch,headers,202)));
      assert.deepEqual(copies.map(x=>x.replayed).sort(),[false,true,true]);
      const ticket=copies.find(x=>!x.replayed);
      assert.ok(copies.every(x=>x.runId===ticket.runId&&x.inputVersion===preview.inputVersion));
      const duplicate=await call(path,patch,{...headers,'Idempotency-Key':randomUUID()},409);
      assert.equal(duplicate.code,'HAS_SUCCESSOR');
      const job=await complete(ticket);
      const receipt=await call('/api/runs/receipt',{intentVersion:preview.intentVersion},{'Idempotency-Key':key});
      assert.deepEqual([receipt.runId,receipt.inputVersion,receipt.intentVersion],
        [job.runId,job.inputVersion,preview.intentVersion]);
      const earlier=await call(url);
      assert.equal(earlier.successorRunId,job.runId);
      assert.deepEqual(earlier.report,parent.report);assert.deepEqual(await call(url+'/report'),parent.report);
      const replies=[];
      for(const message of questions)replies.push(await call('/api/assistant/messages',{message,runId:job.runId}));
      revisions++;
      await check();
      return {job,replies,preview};
    },
    async close(){assert.ok((await server.shutdown()).drained)}
  };
}
