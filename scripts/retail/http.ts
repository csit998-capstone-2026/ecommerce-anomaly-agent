import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createAppServer} from '../../src/server.ts';
import {localTokenizer} from '../../src/experiments/replay.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import {readLater,readPrior} from '../recheck/files.js';
import {reviewSales} from '../recheck/sales.js';
import {form,asCsv,timeline,type Signal,type State} from './case.ts';
export type Sample={slot:number;store:string;sku:string;seen:number[];signal:Signal};

export async function exercise(group:Sample[],request:typeof fetch=fetch){
  const server=createAppServer({contextTokenCounter:await localTokenizer()});
  server.listen(0,'127.0.0.1');
  try{
    await once(server,'listening');
    const address=server.address();assert.ok(address&&typeof address==='object');
    const base='http://127.0.0.1:'+address.port;
    const jobs=new Set<string>(),ids=new Set<string>();
    const count={tasks:0,confirmed:0,downloads:0,receipts:0,replays:0,reads:0,strong:0,
      steady:0,fragile:0,limited:0,below:0,later:0,relapse:0};
    async function api(path:string,body?:object,headers:Record<string,string>={},status=200){
      const res=await request(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...headers},
        body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(12000)});
      const id=res.headers.get('x-request-id');
      assert.equal(res.status,status);assert.ok(id&&!ids.has(id));ids.add(id);
      return res.json();
    }
    for(const {slot,store,sku,seen,signal} of group){
      assert.equal(seen.length,42);
      const input=form(slot,store,sku,seen.slice(0,28)),inputVersion=versionOf(input);
      const key={'Idempotency-Key':randomUUID()};
      const create=()=>api('/api/runs',input,{...key,'X-Input-Version':inputVersion},202);
      const first=await create(),next=await create(),{runId}=first;
      assert.ok(!jobs.has(runId));jobs.add(runId);
      assert.ok(first.replayed===false&&next.replayed===true&&next.runId===runId);
      count.replays++;
      const path='/api/runs/'+runId;
      let done=await api(path);
      for(let i=0;i<200&&['running','queued'].includes(done.status);i++){await delay(15);done=await api(path)}
      assert.equal(done.status,'completed');count.tasks++;
      assert.equal(done.progress.reads,done.report.queriedMetrics.length);
      assert.equal(done.integrity.unresolved,0);count.reads+=done.progress.reads;
      const receipt=await api('/api/runs/receipt',{intentVersion:inputVersion},key);
      assert.deepEqual(receipt,{kind:'diagnosis',runId,inputVersion,intentVersion:inputVersion,status:'completed'});
      count.receipts++;
      const r=await api(path+'/report');count.downloads++;
      assert.ok(r.inputVersion===inputVersion&&r.runId===runId&&r.sourceDeclaration.authenticated===false);
      assert.equal(JSON.stringify(r)===JSON.stringify(done.report),true);
      if(r.verification.status==='supported')count.strong++;
      assert.equal(r.outcome,'uncertain');assert.equal(r.evidence.length,0);
      assert.equal(r.observations.length,28);
      const ref=readPrior(JSON.stringify(r),{id:runId,version:inputVersion,store,sku,outcome:'uncertain',
        before:input.diagnosisCase.baselineWindow,after:input.diagnosisCase.anomalyWindow});
      const csv=asCsv(slot,store,sku,seen.slice(28)),{counts}=readLater(csv,ref);
      const dates=timeline(slot);
      const v=reviewSales(ref,counts,dates[28],dates[41],dates[42]);
      assert.equal(signal.state,v.status);
      assert.ok(signal.sku===sku&&BigInt(signal.B)===ref.total&&BigInt(signal.X)===v.weeks[0].total&&BigInt(signal.Y)===v.weeks[1].total);
      count[v.status as State]++;count.confirmed++;
    }
    const ops=await api('/api/operations'),n=group.length;
    const {counts:c,adapters:a}=ops;
    assert.deepEqual([c.accepted,c.completed,c.replayed,ops.receipts.found,jobs.size],[n,n,n,n,n]);
    assert.deepEqual([count.strong,c.failed,c.rejected,c.cancelled,a.active],[0,0,0,0,0]);
    assert.equal(count.reads,c.reads);assert.equal(count.reads,a.calls);
    return count;
  }finally{await server.shutdown()}
}
