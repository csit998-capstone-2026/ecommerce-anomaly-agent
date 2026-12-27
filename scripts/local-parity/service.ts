import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {createAppServer} from '../../src/server.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import {localTokenizer} from '../../src/experiments/replay.ts';
import {questions,type Counts} from './compare.ts';
import type {BusinessDataset} from '../../src/data/json-tools.ts';

export async function service(counted:boolean){
  const server=createAppServer(counted?{contextTokenCounter:await localTokenizer()}:{});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr==='object');
  const base='http://127.0.0.1:'+addr.port;
  const ids=new Set<string>();
  async function api(path:string,body?:unknown,headers:Record<string,string>={},status=200){
    const response=await fetch(base+path,{method:body===undefined?'GET':'POST',
      body:JSON.stringify(body),headers:{'Content-Type':'application/json',...headers},
      signal:AbortSignal.timeout(15000),redirect:'error'});
    const id=response.headers.get('x-request-id'),value=await response.json();
    assert.equal(response.status,status,'Unexpected HTTP status '+response.status);
    assert.ok(id&&!ids.has(id));ids.add(id);
    return value;
  }
  return {
    async get(id:string):Promise<BusinessDataset>{
      assert.match(id,/^\d{5}[A-Z]{0,2}$/);
      const data=await api('/api/datasets/uci/'+id);
      assert.equal(data.diagnosisCase.skuId,id);
      return data;
    },
    async issue(input:BusinessDataset){
      const version=versionOf(input);
      const ticket=await api('/api/runs',input,{'Idempotency-Key':randomUUID(),'X-Input-Version':version},202);
      const {runId}=ticket,path='/api/runs/'+runId;
      assert.deepEqual([ticket.inputVersion,ticket.statusUrl,ticket.replayed],[version,path,false]);
      let job=await api(path);
      for(let i=0;i<500&&['queued','running'].includes(job.status);i++){
        await delay(10);job=await api(path);
      }
      assert.deepEqual([job.runId,job.inputVersion,job.status,job.integrity.unresolved],[runId,version,'completed',0]);
      const report=await api(path+'/report');
      assert.deepEqual(report,job.report);
      assert.deepEqual([report.runId,report.inputVersion,report.diagnosisCase,report.queriedMetrics.length,report.repairRounds],
        [runId,version,input.diagnosisCase,job.progress.reads,job.progress.repairs]);
      const answers=[];
      for(const [i,message] of questions.entries()){
        const topic=i===2?answers[i-1]?.topic:undefined;
        answers.push(await api('/api/assistant/messages',{runId,message,topic}));
      }
      return {report,answers};
    },
    async check(t:Counts){
      const {counts:c,adapters:a,capacity:k,http:{counts:q}}=await api('/api/operations');
      assert.deepEqual([c.accepted,c.completed,c.reads,c.repairs,a.calls],[t.pairs,t.pairs,t.reads,t.repairs,t.reads]);
      assert.deepEqual([k.queued,k.running,k.draining,a.active],[0,0,0,0]);
      assert.equal(c.failed+c.rejected+c.cancelled+c.timedOut+c.replayed,0);
      assert.equal(q.active+q.rejected+q.failed+q.disconnected,0);
      assert.equal(q.total,q.responded);assert.equal(q.total,ids.size-1);
      return {completed:c.completed,reads:c.reads,repairs:c.repairs};
    },
    async close(){assert.ok((await server.shutdown()).drained)}
  };
}
