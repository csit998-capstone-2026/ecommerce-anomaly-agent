import assert from 'node:assert/strict';
import {startWave,mature,checkTiming,type Timing} from './soak-clock.ts';
import { once } from 'node:events';
import { createHash,hash } from 'node:crypto';
import { appendFile,glob,readFile,writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../src/server.ts';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import type { BusinessDataset } from '../src/data/json-tools.ts';
import type { createRunStore } from '../src/runtime/run-store.ts';

type Stats=ReturnType<ReturnType<typeof createRunStore>['operations']>;
type Options={rounds:number;intervalMs:number;localTokenizer:boolean};
const sources=['samples/02','examples/joint','examples/gap','examples/steady','examples/timing','basket-example',
  'samples/01','samples/03','samples/04','samples/05','samples/06','uci-example','examples/weekday'];
const fault=(index:number)=>index%60===5?'timeout' as const:
  (['complete','cancel','error','inconsistent'] as const)[index%4]!;
export function wavePlan(index:number){return {source:index%sources.length,mode:fault(index)}}
const retention=600_000;
const waveSize=6;
const root=new URL('../',import.meta.url);
const digest=(data:unknown)=>hash('sha256',JSON.stringify(data));
type Mode=ReturnType<typeof fault>;
interface Row extends Timing {
  index:number;source:number;mode:Mode;at:number;end:number;waveMs:number;
  renew:boolean;renewAge:number;responses:number;calls:number;rssMiB:number;heapMiB:number;
  httpCounted:number;httpRejected:number;activeAtEnd:number;physicalPeak:number;
  result:string;counts:Stats['counts'];direct:Stats['direct'];peak:number;adapters:number;
}
function stats(list:number[]){
  const sorted=list.toSorted((a,b)=>a-b);
  return {min:sorted[0],p50:sorted[Math.ceil(sorted.length*.5)-1],p95:sorted[Math.ceil(sorted.length*.95)-1],
    max:sorted.at(-1)};
}

export function summarizeSoak(rows:Row[]){
  assert.ok(rows.length);
  const modes={complete:0,cancel:0,error:0,inconsistent:0,timeout:0};
  let renewals=0,responses=0,calls=0;
  const results=new Map<number,string>();
  const cells=new Set<string>();
  let lastEnd=0;
  for(const [i,row] of rows.entries()){
    assert.equal(row.index,i);
    assert.equal(row.source,i%sources.length);
    assert.equal(row.mode,fault(i));
    assert.ok(row.end>=row.at&&row.at>=lastEnd);
    assert.ok(row.waveMs>=0&&row.end-row.at+10>=row.waveMs);
    lastEnd=row.end;
    modes[row.mode]++;
    cells.add(row.source+'/'+row.mode);
    if(row.renew){assert.ok(row.renewAge>=retention);renewals++;}
    else assert.equal(row.renewAge,0);
    const n=i+1,c=row.counts;
    assert.equal(c.accepted,n*4+renewals);
    assert.equal(c.completed,n*2+modes.complete+renewals);
    assert.equal(c.cancelled,n+modes.cancel);
    assert.equal(c.failed,modes.error+modes.inconsistent+modes.timeout);
    assert.equal(c.accepted,c.completed+c.cancelled+c.failed);
    assert.equal(c.replayed,n*waveSize);
    assert.equal(c.timedOut,modes.timeout);
    assert.equal(c.queueTimedOut,0);
    assert.equal(c.evictions,c.accepted-3);
    for(const count of [c.preconditionFailed,c.rejected,c.expiredKeys,c.conflicts,row.direct.completed,row.direct.rejected]){
      assert.equal(count,n);
    }
    assert.equal(row.direct.failed,0);
    assert.equal(row.direct.active,0);
    assert.equal(row.direct.accepted,n);
    assert.equal(row.peak,1);
    assert.equal(row.calls,4+Number(row.renew));
    assert.ok(Number.isSafeInteger(row.responses)&&row.responses>=22);
    assert.equal(row.httpCounted,responses+row.responses-2*n);
    assert.equal(row.httpRejected,n*7-modes.complete);
    assert.equal(row.activeAtEnd,0);
    assert.ok([1,2].includes(row.physicalPeak));
    if(i){
      assert.ok(row.physicalPeak>=rows[i-1]!.physicalPeak);
      assert.ok(row.adapters>rows[i-1]!.adapters);
    }
    assert.ok(row.rssMiB>0&&row.heapMiB>0&&row.adapters>0);
    assert.match(row.result,/^[a-f0-9]{64}$/);
    if(results.has(row.source))assert.equal(results.get(row.source),row.result);
    results.set(row.source,row.result);
    responses+=row.responses;calls+=row.calls;
  }
  const last=rows.at(-1)!;
  const gaps=rows.slice(1).map((r,i)=>r.at-rows[i]!.at);
  if(rows.length>=780)assert.equal(cells.size,sources.length*5);
  return {complete:rows.length,modes,renewals,responses,calls,distinctInputs:results.size,
    cellsCovered:cells.size,cellsPossible:sources.length*5,
    httpCounted:last.httpCounted,httpRejected:last.httpRejected,physicalPeak:last.physicalPeak,idleChecks:rows.length,
    counters:last.counts,direct:last.direct,adapterCalls:last.adapters,peak:last.peak,
    elapsedMs:last.end-rows[0]!.at,maxStartGapMs:gaps.length?Math.max(...gaps):0,
    waveMs:stats(rows.map(r=>r.waveMs)),rssMiB:stats(rows.map(r=>r.rssMiB)),heapMiB:stats(rows.map(r=>r.heapMiB))};
}

export async function signature(){
  const paths=['src/{runtime,domain,assistant,agent,algorithms}/**/*.ts','src/server.ts','src/experiments/replay.ts',
    'src/data/{fixtures,json-tools,snapshot-tools}.ts','scripts/operator-soak.ts','scripts/soak-clock.ts','package-lock.json',
    'specs/002-operator-reliability/soak-clock.md',
    'specs/002-operator-reliability/soak.md','data/mock-v1/files/examples/sample-*.json',
    'data/rehearsal/*.json','data/uci-replay/example.json'];
  const files=(await Array.fromAsync(glob(paths,{cwd:fileURLToPath(root)}))).map(f=>f.replaceAll('\\','/')).sort();
  assert.ok(files.includes('scripts/operator-soak.ts')&&files.includes('src/runtime/run-store.ts'));
  const h=createHash('sha256');
  for(const file of files)h.update(file+'\0').update(await readFile(new URL(file,root))).update('\0');
  return {files,digest:h.digest('hex')};
}

function optionsOk({rounds,intervalMs,localTokenizer}:Options){
  assert.ok(Number.isSafeInteger(rounds)&&rounds>0&&rounds<=10000);
  assert.ok(Number.isSafeInteger(intervalMs)&&intervalMs>=0&&intervalMs<=600000);
  assert.equal(typeof localTokenizer,'boolean');
}

export async function exerciseService(options:Options,onRow?:(r:Row)=>Promise<void>){
  optionsOk(options);
  const {rounds,intervalMs,localTokenizer}=options;
  const rows:Row[]=[];
  const contextTokenCounter=localTokenizer?await (await import('../src/experiments/replay.ts')).localTokenizer():undefined;
  let count=0,requests=0;
  const ids=new Set<string>();
  let hook:{mode:Mode;gate:ReturnType<typeof Promise.withResolvers<void>>}|null=null;
  const server=createAppServer({maxRecords:3,maxConcurrent:1,runTimeoutMs:2400,queueTimeoutMs:30_000,
    keyRetentionMs:retention,contextTokenCounter,diagnose:async (scope,tools,config)=>{
      count++;
      const active=hook;
      hook=null;
      if(active){
        await active.gate.promise;
        if(active.mode==='error')throw Error('simulated runner failure');
      }
      const report=await diagnoseWithTools(scope,tools,config);
      if(active?.mode==='inconsistent')report.diagnosisCase.skuId+='-altered';
      return report;
    }});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  async function request(path:string,expected=200,body?:unknown,headers:Record<string,string>={}){
    const response=await fetch(base+path,{method:body!==undefined?'POST':'GET',headers:{'content-type':'application/json',...headers},
      body:body!==undefined?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15_000)});
    requests++;
    const id=response.headers.get('x-request-id');
    assert.ok(id&&/^[0-9a-f-]{36}$/.test(id)&&!ids.has(id),'missing or reused request id');
    ids.add(id);
    const text=await response.text();
    assert.equal(response.status,expected,'unexpected HTTP status at '+path.split('/')[2]+': '+response.status);
    return response.headers.get('content-type')?.startsWith('application/json')?JSON.parse(text):text;
  }
  const submit=(input:BusinessDataset,key:string,status=202,version?:string)=>request('/api/runs',status,input,
    {'idempotency-key':key,...(version?{'x-input-version':version}:{})});
  const end=async(path:string)=>{
    const until=performance.now()+18000;
    do{
      const task=await request(path);
      if(!['running','queued'].includes(task.status))return task;
      await wait(20);
    }while(performance.now()<until);
    throw Error('polling deadline');
  };
  let probe:{at:number;tick:number;key:string;input:BusinessDataset;id:string}|undefined;
  const results=new Map<number,string>();
  try{
    for(let i=0;i<rounds;i++){
      const startPoint=await startWave(rows.at(-1),intervalMs);
      const {at,tick,rechecks}=startPoint,{source,mode}=wavePlan(i);
      requests=0;count=0;ids.clear();
      let renew=false,renewAge=0,renewTickAge=0;
      if(probe&&mature(probe,startPoint,retention)){
        renew=true;renewAge=at-probe.at;renewTickAge=tick-probe.tick;
        const next=await submit(probe.input,probe.key);
        assert.equal(next.replayed,false);
        assert.notEqual(next.runId,probe.id);
        assert.equal((await end(next.statusUrl)).status,'completed');
        probe=undefined;
      }
      const input:BusinessDataset=await request('/api/datasets/'+sources[source]);
      const version=(await request('/api/datasets/validate',200,input)).inputVersion;
      const prefix='wave-'+i+'-';
      const gate=Promise.withResolvers<void>();
      hook={gate,mode};
      let waveMs=0;
      let thirdPath='';
      const waitingKey=prefix+'queued';
      try{
        const start=performance.now();
        const copies=await Promise.all(Array.from({length:waveSize},()=>submit(input,prefix+'first',202,version)));
        waveMs=Math.round(performance.now()-start);
        const first=copies[0];
        assert.equal(copies.filter(r=>!r.replayed).length,1);
        assert.ok(copies.every(x=>x.runId===first.runId&&x.inputVersion===version));
        assert.equal(hook,null);
        await submit({...input,synthetic:!input.synthetic},prefix+'first',409);
        await submit(input,prefix+'stale',412,'old-version');
        const queued=await submit(input,waitingKey);
        const third=await submit(input,prefix+'third');
        thirdPath=third.statusUrl;
        assert.equal(third.queuePosition,2);
        await submit(input,prefix+'fourth',429);
        await request('/api/diagnose-dataset',429,input);
        await request('/api/health');
        for(let j=0;j<2;j++)assert.equal((await request(queued.statusUrl+'/cancel',200,{})).status,'cancelled');
        if(!probe)probe={at:Date.now(),tick:performance.now(),key:waitingKey,id:queued.runId,input};
        if(mode==='cancel')await request(first.statusUrl+'/cancel',200,{});
        if(mode!=='timeout')gate.resolve();
        const a=await end(first.statusUrl);
        if(mode==='complete')assert.equal(a.status,'completed');
        else if(mode==='cancel')assert.equal(a.status,'cancelled');
        else{
          assert.equal(a.status,'failed');
          assert.equal(a.failureCode,mode==='timeout'?'deadline':mode==='inconsistent'?'inconsistent':'execution');
        }
        const replay=await submit(input,prefix+'first');
        assert.ok(replay.replayed&&replay.runId===first.runId&&replay.status===a.status);
        if(mode!=='complete')await request(first.statusUrl+'/report',409);
      }finally{gate.resolve();hook=null;}
      const task=await end(thirdPath);
      assert.equal(task.status,'completed');
      const downloaded=await request(thirdPath+'/report');
      assert.deepEqual(downloaded,task.report);
      assert.deepEqual(downloaded.figures,task.dashboard.run.figures);
      assert.deepEqual(downloaded.salesSummary,task.dashboard.run.salesSummary);
      assert.equal(task.inputVersion,version);
      assert.equal(downloaded.inputVersion,version);assert.equal(downloaded.runId,task.runId);
      const mismatch=await request('/api/assistant/messages',409,{runId:task.runId,message:'那它有什么反证？',
        topic:{runId:task.runId,subject:'stockout',inputVersion:version==='0'.repeat(64)?'1'.repeat(64):'0'.repeat(64)}});
      assert.equal(mismatch.code,'TOPIC_MISMATCH');assert.ok(!mismatch.answer);
      const reply=await request('/api/assistant/messages',200,{runId:task.runId,message:'主要证据有哪些？'});
      assert.equal(reply.runId,task.runId);assert.equal(reply.inputVersion,version);
      assert.ok(reply.referenceIds.every((id:string)=>downloaded.context.items.some((c:{id:string})=>c.id===id)));
      assert.ok((await request(thirdPath+'/brief')).includes(task.runId));
      const fourth=await submit(input,prefix+'fourth');
      assert.ok(!fourth.replayed);
      await submit(input,waitingKey,410);
      const rerun=await end(fourth.statusUrl);
      assert.equal(rerun.status,'completed');
      const single=await request('/api/diagnose-dataset',200,input,{'x-input-version':version});
      const {runId,...published}=downloaded;
      const {runId:another,...second}=rerun.report;
      assert.notEqual(runId,another);
      assert.deepEqual(single.report,published);
      assert.deepEqual(single.report,second);
      assert.deepEqual(single.dashboard,task.dashboard);
      const fingerprint=digest(published);
      if(results.has(source))assert.equal(fingerprint,results.get(source));
      results.set(source,fingerprint);
      const ops:Stats&{http:{counts:Record<string,number>}}=await request('/api/operations');
      const h=ops.http.counts;
      assert.equal(h.failed+h.disconnected+h.active,0);
      assert.equal(h.total,h.responded+h.rejected);
      assert.equal(ops.keys.available+ops.keys.protected+ops.keys.retained,ops.keys.limit);
      assert.ok(ops.keys.retained<ops.keys.limit&&ops.sharing.retainedAliases<=ops.sharing.aliasLimit);
      const physical=ops.adapters.physical;
      assert.equal(physical.timeouts+physical.blocked,0);
      assert.equal(ops.capacity.retained,3);
      const activeAtEnd=ops.capacity.occupied+ops.capacity.draining+ops.capacity.queued+ops.capacity.running+
        ops.ingress.active+ops.adapters.active+physical.draining;
      assert.equal(activeAtEnd,0);
      for(const metric of Object.values(ops.adapters.metrics)){
        assert.equal(metric.calls,metric.aborted+metric.errors+metric.succeeded);
        assert.ok(metric.duration.samples<=ops.adapters.window);
      }
      const memory=process.memoryUsage();
      const row={index:i,source,mode,at,tick,rechecks,end:Date.now(),endTick:performance.now(),
        waveMs,renew,renewAge,renewTickAge,responses:requests,
        calls:count,rssMiB:Math.round(memory.rss/1048576),heapMiB:Math.round(memory.heapUsed/1048576),
        activeAtEnd,physicalPeak:physical.peak,httpCounted:h.total,httpRejected:h.rejected,
        result:fingerprint,counts:ops.counts,direct:ops.direct,peak:ops.capacity.peak,adapters:ops.adapters.calls};
      const prior=rows.at(-1);
      assert.equal(row.httpCounted,(prior?.httpCounted??0)+requests-2);
      assert.equal(row.httpRejected,(prior?.httpRejected??0)+(mode==='complete'?6:7));
      checkTiming(prior?[prior,row]:[row],intervalMs,retention);
      rows.push(row);
      if(onRow)await onRow(row);
    }
  }finally{
    server.closeAllConnections();server.close();
  }
  return rows;
}

if(import.meta.main){
  const [mode,id,size,pause,tokenArg]=process.argv.slice(2);
  assert.match(id??'',/^operator-[a-z0-9-]{1,48}$/);
  const target=new URL('eval/results/'+id+'.ndjson',root);
  if(mode==='--check'){
    const entries=(await readFile(target,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    const header=entries.shift(),footer=entries.pop();
    assert.equal(header.format,'998-soak-v3');
    optionsOk(header.options);
    assert.equal(header.options.rounds,entries.length);
    assert.deepEqual(header.sources,sources);
    assert.equal(header.waveSize,waveSize);assert.equal(header.expectedKeyRetentionMs,retention);
    assert.ok(Date.parse(header.startedAt)<=entries[0].at&&Date.parse(footer.finishedAt)>=entries.at(-1).end);
    for(const [i,row] of entries.entries())if(i)assert.ok(row.at+10>=entries[i-1].at+header.options.intervalMs);
    assert.deepEqual(header.source,await signature());
    assert.equal(footer.rowsHash,digest(entries));
    const result=summarizeSoak(entries);
    if(result.elapsedMs>retention+header.options.intervalMs+60000)assert.ok(result.renewals>0);
    assert.deepEqual(result,footer.summary);
    assert.deepEqual(checkTiming(entries,header.options.intervalMs,retention),footer.timing);
    assert.equal(footer.complete,true);
    console.log(id,'verified',result.complete,'waves,',result.renewals,'renewals,',result.elapsedMs,'ms');
  }else{
    assert.equal(mode,'--run');
    assert.ok(tokenArg===undefined||tokenArg==='--local-tokenizer');
    const options={rounds:Number(size),intervalMs:Number(pause),localTokenizer:!!tokenArg};
    optionsOk(options);
    const source=await signature();
    const header={format:'998-soak-v3',node:process.version,source,options,startedAt:new Date().toISOString(),
      expectedKeyRetentionMs:retention,waveSize,sources};
    await writeFile(target,JSON.stringify(header)+'\n',{flag:'wx'});
    try{
      const rows=await exerciseService(options,async row=>{
        await appendFile(target,JSON.stringify(row)+'\n');
        if(row.renew||row.index%30===0)console.log(new Date().toISOString(),row.index+1,'waves',row.renew?'renewed':'');
      });
      const summary=summarizeSoak(rows),timing=checkTiming(rows,options.intervalMs,retention);
      assert.deepEqual(source,await signature());
      await appendFile(target,JSON.stringify({complete:true,finishedAt:new Date().toISOString(),
        rowsHash:digest(rows),summary,timing})+'\n');
      console.log(summary,timing);
    }catch(error){
      await appendFile(target,JSON.stringify({complete:false,finishedAt:new Date().toISOString(),
        error:error instanceof Error?error.name:'unknown'})+'\n');
      throw error;
    }
  }
}
