import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID,hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {createAppServer} from '../src/server.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {casesFor} from './market/generate.ts';
import {classify} from './market/methods.ts';
import {saveOnce} from './market-study.ts';

const target=new URL('../eval/results/market-http.json',import.meta.url);
const digest=(obj:unknown)=>hash('sha256',JSON.stringify(obj));

export async function marketHttp(request:typeof fetch=fetch){
  const token=await localTokenizer();
  const server=createAppServer({contextTokenCounter:token});
  const rows=[];
  const identifiers=new Set<string>();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const address=server.address();
    assert.ok(address&&typeof address==='object');
    const base='http://127.0.0.1:'+address.port;
    const api=async (path:string,body?:unknown,headers:Record<string,string>={},status=200)=>{
      const res=await request(base+path,{body:JSON.stringify(body),method:body?'POST':'GET',
        headers:{'Content-Type':'application/json',...headers},redirect:'error',signal:AbortSignal.timeout(10000)});
      assert.equal(res.status,status);
      const id=res.headers.get('x-request-id');
      assert.ok(id&&!identifiers.has(id));identifiers.add(id);
      return res.json();
    };
    for(const product of [0,1,2]){
      for(const {input} of casesFor('confirmation',product)){
        const version=versionOf(input);
        // Deliberately no scenario quote or answer in this product-path replay.
        const expected=await diagnoseWithTools(input.diagnosisCase,createSnapshotReadTools(input,version),{
          synthetic:true,provenance:input.provenance,contextTokenCounter:token});
        const want=classify(expected.verification,expected.ranking,expected.queriedMetrics);
        assert.equal((await api('/api/datasets/validate',input)).inputVersion,version);
        const key=randomUUID();
        const post=()=>api('/api/runs',input,{'Idempotency-Key':key,'X-Input-Version':version},202);
        const [first,second]=await Promise.all([post(),post()]);
        assert.equal(first.runId,second.runId);
        assert.deepEqual([first.replayed,second.replayed].sort(),[false,true]);
        assert.equal(first.inputVersion,version);assert.equal(second.inputVersion,version);
        const path='/api/runs/'+first.runId;
        let done=await api(path);
        for(let i=0;['queued','running'].includes(done.status)&&i<150;i++){
          await delay(20);done=await api(path);
        }
        assert.equal(done.status,'completed');
        const receipt=await api('/api/runs/receipt',{intentVersion:version},{'Idempotency-Key':key});
        assert.equal(receipt.runId,first.runId);assert.equal(receipt.inputVersion,version);
        assert.equal(receipt.intentVersion,version);assert.equal(receipt.status,'completed');
        const report=await api(path+'/report');
        assert.deepEqual(report,done.report);
        assert.equal(report.runId,first.runId);assert.equal(report.inputVersion,version);
        assert.deepEqual(report.diagnosisCase,input.diagnosisCase);
        assert.deepEqual(report.salesSummary,done.dashboard.run.salesSummary);
        assert.deepEqual(report.figures,done.dashboard.run.figures);
        const got=classify(report.verification,report.ranking,report.queriedMetrics);
        assert.deepEqual(got,want);
        assert.deepEqual(report.queriedMetrics,expected.queriedMetrics);
        assert.deepEqual(report.verification,JSON.parse(JSON.stringify(expected.verification)));
        assert.deepEqual(report.context,JSON.parse(JSON.stringify(expected.context)));
        rows.push({id:input.diagnosisCase.caseId,inputVersion:version,...got,
          outcome:report.outcome,diagnosis:digest([report.verification,report.queriedMetrics,report.context])});
      }
    }
    const ops=await api('/api/operations'),n=rows.length;
    const {accepted,completed,failed,cancelled,replayed,reads}=ops.counts;
    assert.deepEqual([accepted,completed,replayed,ops.receipts.found],[n,n,n,n]);
    assert.equal(failed+cancelled+ops.http.counts.failed+ops.http.counts.disconnected,0);
    assert.equal(reads,rows.reduce((s,x)=>s+x.reads.length,0));
    assert.equal(ops.adapters.calls,reads);
    assert.ok((await server.shutdown()).drained);
    return {format:'market-http-1',runtime:(await sourceSnapshot()).sourceSha256,rows,
      counts:{accepted,completed,receipts:ops.receipts.found,replayed,reads}};
  }finally{await server.shutdown()}
}

if(import.meta.main){
  const mode=process.argv[2];
  if(!['--record','--reproduce'].includes(mode!)||process.argv.length!==3)throw Error('Use --record or --reproduce');
  const result=await marketHttp();
  if(mode==='--record')await saveOnce(target,result);
  else assert.deepEqual(result,JSON.parse(await readFile(target,'utf8')));
  console.log(mode,result.counts,digest(result));
}
