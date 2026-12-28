import assert from 'node:assert/strict';
import {hash,createHash} from 'node:crypto';
import {once} from 'node:events';
import {glob,readFile,writeFile} from 'node:fs/promises';
import type {AddressInfo} from 'node:net';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {createAppServer} from '../src/server.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import type {BusinessDataset} from '../src/data/json-tools.ts';

const root=new URL('../',import.meta.url);
const sources=['samples/02','examples/joint','examples/gap','examples/steady','examples/timing','basket-example',
  'samples/01','samples/03','samples/04','samples/05','samples/06','uci-example'];
const trials=120;
const indexPair=(i:number)=>[i%sources.length,(i+5)%sources.length];
const fingerprint=(o:unknown)=>hash('sha256',JSON.stringify(o));
const expectedStates=[[2,2,2,0],[2,1,1,1],[2,2,0,0],[0,0,0,0]];
const path=new URL('eval/results/concurrency-study.json',root);

export async function sourceStamp(){
  const globs=['src/{agent,domain,algorithms,assistant,runtime}/**/*.ts','src/data/{fixtures,json-tools,snapshot-tools}.ts',
    'src/server.ts','src/experiments/replay.ts','scripts/concurrency-study.ts','specs/002-operator-reliability/same-version.md',
    'package-lock.json','data/rehearsal/*.json','data/mock-v1/files/examples/sample-*.json','data/uci-replay/example.json'];
  const files=(await Array.fromAsync(glob(globs,{cwd:fileURLToPath(root)}))).map(x=>x.replaceAll('\\','/')).sort();
  const h=createHash('sha256');
  for(const name of files)h.update(name+'\0').update(await readFile(new URL(name,root))).update('\0');
  return {files,digest:h.digest('hex')};
}

interface Row {
  index:number;inputs:number[];cancelAt:number;states:number[][];physical:number;peak:number;signatures:string[];
  responses:number;checks:number;httpAccounted:number;httpRejected:number;
  accepted:number;completed:number;cancelled:number;replayed:number;activeJoins:number;reportJoins:number;
  guardedCancels:number;directSuccess:number;directRejected:number;receiptKeys:number;lateResultsHeld:number;
}

export function verifyWaves(rows:Row[]){
  assert.ok(rows.length>0&&rows.length<=trials);
  const results=new Map<number,string>();
  let responses=0,checks=0;
  for(const [i,r] of rows.entries()){
    const n=i+1;
    assert.equal(r.index,i);
    assert.deepEqual(r.inputs,indexPair(i));
    assert.equal(r.cancelAt,i%2);
    assert.deepEqual(r.states,expectedStates);
    assert.equal(r.physical,6);
    assert.equal(r.peak,2);
    assert.equal(r.signatures.length,2);
    for(const [p,source] of r.inputs.entries()){
      const signature=r.signatures[p]!;
      assert.match(signature,/^[0-9a-f]{64}$/);
      if(results.has(source))assert.equal(results.get(source),signature);
      results.set(source,signature);
    }
    assert.ok(Number.isSafeInteger(r.responses)&&r.responses>=40);
    assert.equal(r.checks,4);
    responses+=r.responses;
    checks+=r.checks;
    assert.equal(r.httpAccounted,responses-checks);
    assert.equal(r.httpRejected,9*n);
    assert.equal(r.accepted,5*n);
    assert.equal(r.completed,3*n);
    assert.equal(r.cancelled,2*n);
    assert.equal(r.replayed,6*n);
    assert.equal(r.activeJoins,5*n);
    assert.equal(r.reportJoins,n);
    assert.equal(r.guardedCancels,n);
    assert.equal(r.directSuccess,2*n);
    assert.equal(r.directRejected,2*n);
    assert.equal(r.receiptKeys,11*n);
    assert.equal(r.lateResultsHeld,1);
  }
  const rounds=rows.length,last=rows.at(-1)!;
  const {activeJoins,reportJoins,replayed,completed,cancelled,peak,directSuccess,directRejected,guardedCancels}=last;
  return {rounds,distinctInputs:results.size,responses,monitorReads:checks,apiRequests:last.httpAccounted,
    frontRequests:10*rounds,frontAccepted:2*rounds,admitted:last.accepted,completed,cancelled,activeJoins,reportJoins,
    replayed,peak,directSuccess,directRejected,guardedCancels,drainChecks:rounds,
    lateResultsHeld:rows.reduce((n,row)=>n+row.lateResultsHeld,0),reportPairs:2*rounds,
    stableDigest:fingerprint(rows.map(({responses,checks,httpAccounted,...facts})=>facts))};
}

function makeLatch(){
  return {ready:Promise.withResolvers<void>(),release:Promise.withResolvers<void>()};
}
async function bounded(promise:Promise<unknown>){
  let deadline:ReturnType<typeof setTimeout>|undefined;
  try{
    await Promise.race([promise,new Promise<never>((_,reject)=>{
      deadline=setTimeout(()=>reject(Error('Worker did not reach its barrier')),15000);
    })]);
  }finally{clearTimeout(deadline)}
}

export async function runWaves(rounds:number,tokenize:boolean){
  assert.ok(Number.isSafeInteger(rounds)&&rounds>0&&rounds<=trials);
  const rows:Row[]=[];
  const gates=new Map<string,ReturnType<typeof makeLatch>>();
  let active=0,peak=0,physical=0,responses=0,checks=0;
  const server=createAppServer({maxRecords:4,maxConcurrent:2,runTimeoutMs:45000,queueTimeoutMs:45000,
    keyRetentionMs:3600000,contextTokenCounter:tokenize?await localTokenizer():undefined,
    diagnose:async (scope,tools,config)=>{
      const gate=gates.get(scope.caseId);
      gates.delete(scope.caseId);
      physical++;
      peak=Math.max(peak,++active);
      try{
        // Complete the actual model-independent analysis, then deliberately hold
        // its publication. Cancellation cannot accelerate this adapter.
        const report=await diagnoseWithTools(scope,tools,config);
        if(gate){gate.ready.resolve();await gate.release.promise}
        return report;
      }finally{active--}
    }});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  async function request(url:string,status=200,body?:unknown,headers:Record<string,string>={}){
    const response=await fetch(base+url,{method:body===undefined?'GET':'POST',
      headers:{'content-type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body),
      signal:AbortSignal.timeout(15000)});
    const result=await response.json();
    responses++;
    if(url==='/api/operations')checks++;
    assert.equal(response.status,status,'Unexpected response for '+url.split('/')[2]+' received '+response.status);
    if(status===429)assert.ok(Number(response.headers.get('retry-after'))>=1);
    return result;
  }
  const end=async(path:string)=>{
    const deadline=performance.now()+16000;
    do{
      const row=await request(path);
      if(row.finishedAt)return row;
      await wait(4);
    }while(performance.now()<deadline);
    throw Error('Timed out waiting for terminal record');
  };
  const prepare=async(source:number)=>{
    const data:BusinessDataset=await request('/api/datasets/'+sources[source]);
    const version=(await request('/api/datasets/validate',200,data)).inputVersion as string;
    return {data,version};
  };
  try{
    for(let i=0;i<rounds;i++){
      peak=physical=responses=checks=0;
      const inputs=indexPair(i),cancelAt=i%2,keep=1-cancelAt;
      const pair=await Promise.all(inputs.map(prepare));
      const locks=[makeLatch(),makeLatch(),makeLatch()];
      const prefix='window-'+i+'-';
      const submit=(p:number,k:string,mode='reuse',status=202,version=pair[p]!.version)=>
        request('/api/runs',status,pair[p]!.data,{'idempotency-key':prefix+k,'x-input-version':version,
          ...(mode?{'x-run-policy':mode}:{})});
      const single=(p:number,status=200)=>request('/api/diagnose-dataset',status,pair[p]!.data,
        {'x-input-version':pair[p]!.version});
      const states:number[][]=[];
      const checkpoint=async()=>{
        const ops=await request('/api/operations');
        const c=ops.capacity;
        assert.equal(c.occupied,active);
        assert.equal(c.occupied,c.running+c.draining+ops.direct.active);
        assert.equal(ops.counts.accepted,ops.counts.completed+ops.counts.failed+ops.counts.cancelled+c.running+c.queued);
        assert.equal(ops.counts.accepted,c.retained+ops.counts.evictions);
        assert.equal(ops.keys.available+ops.keys.retained+ops.keys.protected,ops.keys.limit);
        const state=[c.occupied,c.running,c.queued,c.draining];
        assert.deepEqual(state,expectedStates[states.length]);
        states.push(state);
        return ops;
      };
      try{
        for(const [p,item] of pair.entries())gates.set(item.data.diagnosisCase.caseId,locks[p]!);
        assert.equal(gates.size,2,'Distinct scopes are required at each barrier');
        const requests=await Promise.all(pair.map((_,p)=>
          Promise.all(['a','a','a','b','c'].map(k=>submit(p,p+k)))));
        for(const group of requests){
          assert.equal(new Set(group.map(r=>r.runId)).size,1);
          assert.equal(group.filter(r=>!r.replayed&&!r.reuse).length,1);
          assert.equal(group.filter(r=>r.replayed).length,2);
          assert.equal(group.filter(r=>r.reuse==='active').length,2);
        }
        const [victim,survivor]=[requests[cancelAt]![0],requests[keep]![0]];
        assert.notEqual(victim.runId,survivor.runId);
        await bounded(Promise.all(locks.slice(0,2).map(lock=>lock.ready.promise)));
        gates.set(pair[cancelAt]!.data.diagnosisCase.caseId,locks[2]!);
        const queued=await submit(cancelAt,'queued',''),drop=await submit(keep,'drop','');
        assert.equal(queued.queuePosition,1);assert.equal(drop.queuePosition,2);
        await checkpoint();
        assert.equal((await submit(keep,'extra','fresh',429)).code,'CAPACITY');
        assert.equal((await single(keep,429)).code,'CAPACITY');
        assert.equal((await submit(keep,cancelAt+'b','reuse',409)).code,'KEY_CONFLICT');
        assert.equal((await submit(keep,'stale','reuse',412,pair[cancelAt]!.version)).code,'INPUT_CHANGED');
        assert.ok((await submit(keep,keep+'b')).replayed);
        assert.equal((await submit(cancelAt,'other')).runId,victim.runId);
        const cancel=victim.statusUrl+'/cancel';
        assert.equal((await request(cancel,409,{})).code,'SHARED_RUN');
        assert.equal((await request(cancel,200,{}, {'x-confirm-shared':victim.runId})).status,'cancelled');
        assert.equal((await request(cancel,200,{})).status,'cancelled');
        assert.equal((await request(drop.statusUrl+'/cancel',200,{})).status,'cancelled');
        assert.equal((await single(keep,429)).code,'CAPACITY');
        assert.equal((await request(queued.statusUrl)).queuePosition,1);
        assert.equal(physical,2);
        await checkpoint();
        locks[cancelAt]!.release.resolve();
        await bounded(locks[2]!.ready.promise);
        assert.equal(physical,3);
        await checkpoint();
        assert.equal((await submit(cancelAt,cancelAt+'a')).status,'cancelled');
        const late=await request(victim.statusUrl);
        assert.equal(late.status,'cancelled');
        assert.ok(!late.report&&!late.dashboard);
        await request(victim.statusUrl+'/report',409);
        const lookup=(status:number)=>request('/api/runs/receipt',status,
          {intentVersion:pair[cancelAt]!.version},{'idempotency-key':prefix+'other'});
        assert.equal((await lookup(200)).runId,victim.runId);
        locks[keep]!.release.resolve();locks[2]!.release.resolve();
        const records=await Promise.all(pair.map((_,p)=>end(p===cancelAt?queued.statusUrl:survivor.statusUrl)));
        assert.equal((await request(drop.statusUrl)).startedAt,null);
        const existing=await submit(keep,'ready');
        assert.equal(existing.reuse,'report');
        assert.equal(existing.runId,survivor.runId);
        const fresh=await submit(keep,'extra','fresh');
        assert.notEqual(fresh.runId,survivor.runId);
        const next=await end(fresh.statusUrl);
        assert.equal(next.status,'completed');
        await submit(cancelAt,cancelAt+'a','reuse',410);await lookup(410);
        const signatures:string[]=[];
        for(const [p,record] of records.entries()){
          assert.equal(record.status,'completed');
          assert.equal(record.inputVersion,pair[p]!.version);
          const {runId,...result}=record.report;
          assert.equal(runId,record.runId);
          const sync=await single(p);
          assert.deepEqual(result,sync.report);
          assert.deepEqual(record.dashboard,sync.dashboard);
          if(p===keep){
            const {runId:newId,...duplicate}=next.report;
            assert.equal(newId,fresh.runId);
            assert.deepEqual(duplicate,result);
          }
          signatures.push(fingerprint(result));
        }
        const stats=await checkpoint(),{counts:c,sharing:s,direct:d,keys}=stats;
        assert.equal(c.failed+stats.ingress.active+stats.adapters.active+stats.http.counts.active+
          stats.http.counts.failed+stats.http.counts.disconnected,0);
        for(const value of [c.conflicts,c.expiredKeys,c.preconditionFailed,c.rejected,stats.receipts.found,stats.receipts.gone]){
          assert.equal(value,i+1);
        }
        assert.equal(s.retainedAliases,3);
        assert.equal(keys.retained,7);
        rows.push({index:i,inputs,cancelAt,states,physical,peak,signatures,responses,checks,
          httpAccounted:stats.http.counts.total,httpRejected:stats.http.counts.rejected,
          accepted:c.accepted,completed:c.completed,cancelled:c.cancelled,replayed:c.replayed,
          activeJoins:s.activeJoins,reportJoins:s.reportJoins,guardedCancels:s.guardedCancels,
          directSuccess:d.completed,directRejected:d.rejected,receiptKeys:keys.retained+keys.protected,
          lateResultsHeld:Number(!late.report)});
      }finally{for(const lock of locks)lock.release.resolve();gates.clear()}
    }
  }finally{server.closeAllConnections();server.close()}
  return rows;
}

if(import.meta.main){
  const mode=process.argv[2];
  assert.ok(mode==='--record'||mode==='--check');
  const source=await sourceStamp();
  const rows=await runWaves(trials,true);
  const summary=verifyWaves(rows);
  assert.equal(summary.distinctInputs,12);
  assert.deepEqual(await sourceStamp(),source);
  const schema='operator-concurrency-1';
  const protocol={maxConcurrent:2,maxRecords:4,tokenizer:'cl100k_base',trials};
  if(mode==='--record'){
    const record={schema,source,protocol,node:process.version,rows,rowsDigest:fingerprint(rows),summary};
    await writeFile(path,JSON.stringify(record,null,2)+'\n',{flag:'wx'});
  }else{
    const original=JSON.parse(await readFile(path,'utf8'));
    assert.equal(original.schema,schema);
    assert.deepEqual(original.protocol,protocol);
    assert.deepEqual(original.source,source);
    assert.equal(original.rowsDigest,fingerprint(original.rows));
    assert.deepEqual(verifyWaves(original.rows),original.summary);
    assert.equal(original.summary.rounds,summary.rounds);
    assert.equal(original.summary.stableDigest,summary.stableDigest,'Outcomes or admission sequence changed');
  }
  console.log(summary);
  console.log(hash('sha256',await readFile(path)));
}
