import assert from 'node:assert/strict';
import {hash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {localTokenizer} from '../src/experiments/replay.ts';
import {createDesk} from './followup/server.ts';
import * as csv from '../web/daily-csv.js';
import * as intake from '../web/intake.js';
import * as receipts from '../web/receipts.js';
import * as runtime from '../web/runtime-ui.js';
import {inspectReport} from './direction/artifact.js';
import {reviewDirection} from './direction/signal.js';
import {storeWeek} from './rounds/simulate.ts';
import {practiceRound} from './rounds/practice.js';
import {scanStore,compareRound} from './rounds/screen.js';
import {checkSources,prepareRound} from './rounds/intake.js';
import {createRoundQueue,roundRequest} from './rounds/queue.js';

type Kind='sample'|'mix';
type Sheet={store:number;volumeFirst:boolean;orders:string[][];hash:string;versions:string[];reads:number;actions:string[]};
type Ledger={rows:Sheet[];submitted:number;accepted:number;receipts:number;shared:number;retained:number;
  evicted:number;reads:number;toolCalls:number;ledger:number;drained:boolean};
const sha=(s:string)=>hash('sha256',s);
function fixture(store:number,kind:Kind){
  const example=practiceRound();
  const text=kind==='sample'?example.text:storeWeek('confirmation',store).mix.text;
  const source={...example.source,source:kind==='sample'?example.source.source:'经营排序模拟'};
  const scan=scanStore(text,csv);
  const top=(items:typeof scan.candidates)=>items.slice(0,3).map(v=>v.skuId);
  const volume=top(scan.candidates),stable=top([...scan.candidates].sort(compareRound));
  const volumeFirst=store%2===0;
  assert.equal(volume.length,3);assert.equal(stable.length,3);
  const orders=volumeFirst?[volume,stable]:[stable,volume];
  return {text,source,scan,volume,orders,volumeFirst};
}

export const normalizeLedger=(x:Ledger)=>JSON.stringify(x,null,2)+'\n';
export function confirmLedger(x:Ledger,kind:Kind){
  const fields=(x:object,labels:string)=>assert.deepEqual(Object.keys(x).sort(),labels.split(' ').sort());
  fields(x,'rows submitted accepted receipts shared retained evicted reads toolCalls ledger drained');
  const n=x.rows.length;
  assert.ok(n>0&&n<=240&&x.drained===true);
  if(kind==='sample')assert.equal(n,1);
  let count=0,reads=0;
  const seen=new Set<string>();
  for(const [i,row] of x.rows.entries()){
    fields(row,'store volumeFirst orders hash versions reads actions');
    const {text,orders,volumeFirst}=fixture(i,kind);
    assert.equal(row.store,i);assert.equal(row.volumeFirst,volumeFirst);
    assert.deepEqual(row.orders,orders);assert.equal(row.hash,sha(text));
    const unique=new Set(orders.flat()).size;
    assert.equal(row.versions.length,unique);assert.equal(row.actions.length,unique);
    for(const version of row.versions){
      assert.ok(/^[0-9a-f]{64}$/.test(version)&&!seen.has(version));seen.add(version);
    }
    for(const action of row.actions)assert.ok(['investigate','incomparable','uncertain','joint','normal'].includes(action));
    assert.ok(Number.isSafeInteger(row.reads)&&row.reads>=2*unique);
    count+=unique;reads+=row.reads;
  }
  assert.equal(x.ledger,0);assert.equal(x.submitted,7*n);assert.equal(x.receipts,n);
  assert.equal(x.accepted,count);assert.equal(x.shared,7*n-count);
  assert.equal(x.retained,Math.min(count,20));assert.equal(x.evicted,count-x.retained);
  assert.equal(x.reads,reads);assert.equal(x.toolCalls,reads);
  if(n===240){
    assert.deepEqual([x.accepted,x.submitted,x.shared],[1000,1680,680]);
    // Only the complete frozen confirmation ledger has a published reference.
    // A newly computed run must match every version and decision as well as totals.
    assert.equal(sha(normalizeLedger(x)),'59bd6d5d504410779f9efc0a7bb8ef391771b379bc032f279739cb31e7e68c44');
  }
}

type Capture=(snapshot:NonNullable<ReturnType<ReturnType<typeof createRoundQueue>['snapshot']>>,
  base:string,store:number,selection:number)=>Promise<void>;
async function exercise(kind:Kind,n:number,capture?:Capture):Promise<Ledger>{
  assert.ok(Number.isInteger(n)&&n>=1&&n<=240);
  const tokenCounter=await localTokenizer(),folder=await mkdtemp(join(tmpdir(),'round-http-'));
  const service=createDesk(folder,{contextTokenCounter:tokenCounter});
  const rows:Sheet[]=[],keys=new Set<string>(),ids=new Set<string>();
  const runs=new Map<string,string>();
  let submitted=0,miss=false,expectedKey:string|undefined;
  try{
    service.listen(0,'127.0.0.1');await once(service,'listening');
    const address=service.address();assert.ok(address&&typeof address==='object');
    const base='http://127.0.0.1:'+address.port;
    const request=roundRequest(async(path:string,options:RequestInit)=>{
      const requestHeaders=new Headers(options.headers),key=requestHeaders.get('idempotency-key');
      const res=await fetch(base+path,options);
      const id=res.headers.get('x-request-id');
      assert.ok(id&&!ids.has(id));ids.add(id);
      if(path==='/api/runs'){
        assert.ok(key&&!keys.has(key));keys.add(key);submitted++;
        if(miss){
          miss=false;
          assert.equal(res.status,202);expectedKey=key;
          await res.arrayBuffer();
          throw Error('模拟在客户端收到确认前断线');
        }
      }
      if(path==='/api/runs/receipt'){
        assert.ok(expectedKey);assert.equal(key,expectedKey);expectedKey=undefined;
      }
      return res;
    });
    const tools={request,csv,intake,receipts,runtime,inspectReport,reviewDirection,wait:()=>delay(15)};
    for(let store=0;store<n;store++){
      const {text,source,scan,volume,orders,volumeFirst}=fixture(store,kind);
      const live=new Map<string,{id:string;version:string;reads:number;outcome:string}>();
      for(const [order,selected] of orders.entries()){
        const method=(order===0)===volumeFirst?'volume':'stable';
        const entries=await prepareRound({text,source,scan,selected,method},tools);
        assert.deepEqual(entries.map(row=>row.skuId),selected);
        assert.ok(entries.every(row=>row.phase==='ready'&&row.gaps.length===0),JSON.stringify(entries.map(e=>e.reason)));
        miss=order===0;
        const queue=createRoundQueue(entries,tools);
        assert.ok(queue.start());assert.ok(!queue.start());
        await queue.idle();
        if(!order){
          const q=queue.view();
          assert.deepEqual([q.unknown,q.done],[1,2]);
          assert.equal(q.rows[0].phase,'unknown');assert.ok(queue.retry(0));
          await queue.idle();assert.equal(queue.view().recovered,1);assert.ok(!expectedKey);
        }
        const q=queue.view();
        assert.equal(q.done,3,JSON.stringify(q.rows.map(r=>[r.phase,r.reason])));
        if(capture)await capture(queue.snapshot()!,base,store,order);
        for(const {skuId,id,reads,outcome,reuse} of q.rows){
          const {version}=entries.find(item=>item.skuId===skuId)!;
          if(live.has(skuId)){
            assert.deepEqual(live.get(skuId),{id,version,reads,outcome});
            assert.equal(reuse,'report');
          }else{
            assert.ok(!reuse&&!runs.has(version));
            live.set(skuId,{id,version,reads,outcome});runs.set(version,id);
          }
        }
      }
      const scope={storeId:scan.storeId,skuId:volume[0]};
      const caseId=await csv.dailyCaseId(text,scope.storeId,scope.skuId,scope,null);
      const input=csv.buildDatasetFromDailyCsv({csvText:text,...scope,scope,caseId,...scan.windows,
        ...checkSources(scan,source,intake),provenance:source.source});
      const leader=live.get(scope.skuId!)!;
      const single={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)};
      const validation=await request('/api/datasets/validate',single);
      assert.ok(await intake.preflightMatches(input,validation));assert.equal(validation.inputVersion,leader.version);
      const accepted=await request('/api/runs',{...single,headers:{...single.headers,'X-Input-Version':leader.version,
        'Idempotency-Key':randomUUID(),'X-Run-Policy':'reuse'}});
      assert.ok(runtime.matchesAdmission(accepted,input.diagnosisCase,leader.version,'reuse'));
      assert.equal(accepted.runId,leader.id);assert.equal(accepted.reuse,'report');
      const details=await request('/api/runs/'+leader.id);
      assert.ok(runtime.matchesTask(leader.id,details,leader.version));
      assert.equal(details.outcome,leader.outcome);assert.equal(details.progress.reads,leader.reads);
      const records=[...live.values()];
      rows.push({store,volumeFirst,orders,hash:sha(text),versions:records.map(r=>r.version),
        reads:records.reduce((sum,r)=>sum+r.reads,0),actions:records.map(r=>r.outcome)});
      if(n===240&&(store+1)%40===0)console.log(store+1,'stores');
    }
    assert.equal(new Set(runs.values()).size,runs.size);
    const local=async (p:string)=>{
      const res=await fetch(base+p,{headers:{'X-Followup':'1'},signal:AbortSignal.timeout(10000)});
      assert.equal(res.status,200);return res.json();
    };
    const {counts,sharing,receipts:checked,adapters}=await local('/api/operations');
    const {count}=await local('/api/runs');
    const {totals}=await local('/api/followup/stats');
    assert.equal(counts.accepted,counts.completed);
    assert.equal(counts.accepted,runs.size);assert.equal(sharing.activeJoins,0);
    assert.equal(counts.replayed,0);assert.equal(totals.events,0);assert.equal(keys.size,submitted);
    await service.shutdown();
    const ledger={rows,submitted,accepted:counts.accepted,receipts:checked.found,shared:sharing.reportJoins,
      retained:count,evicted:counts.evictions,reads:counts.reads,toolCalls:adapters.calls,ledger:totals.items,
      drained:!service.listening&&counts.completed===runs.size};
    confirmLedger(ledger,kind);
    return ledger;
  }finally{await service.shutdown();await rm(folder,{recursive:true,force:true})}
}
export const replayRound=(stores=240,capture?:Capture)=>exercise('mix',stores,capture);
export const sampleReplay=()=>exercise('sample',1);

if(import.meta.main){
  const option=process.argv[2];
  assert.ok(['--demo','--record','--check','--reproduce'].includes(option!));
  const path='eval/results/rounds-http.json';
  const report=option==='--demo'?await sampleReplay():option==='--check'?
    JSON.parse(await readFile(path,'utf8')):await replayRound();
  const bytes=normalizeLedger(report);
  if(option==='--record')await writeFile(path,bytes,{flag:'wx'});
  if(option!=='--demo'){
    confirmLedger(report,'mix');assert.equal(report.rows.length,240);
    assert.equal(sha(await readFile(path,'utf8')),sha(bytes));
  }
  const {rows,...totals}=report;
  console.log(rows.length,'stores',totals,sha(bytes));
}
