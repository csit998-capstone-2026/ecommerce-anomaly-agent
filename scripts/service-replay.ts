import assert from 'node:assert/strict';
import {hash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import {readFile} from 'node:fs/promises';
import {createAppServer} from '../src/server.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {parseUniqueJson} from '../src/runtime/input-format.ts';

// Separate list so that no data loaded from a log can choose a request destination.
const paths=['samples/02','examples/joint','examples/gap','examples/steady','examples/timing','basket-example',
  'samples/01','samples/03','samples/04','samples/05','samples/06','uci-example','examples/weekday'];
type Line={source:number;report:string;reads:number};
const digest=(o:unknown)=>hash('sha256',JSON.stringify(o));
function ordered(values:Line[]){
  assert.equal(values.length,paths.length);
  for(const [index,v] of values.entries()){
    assert.equal(v.source,index);
    assert.match(v.report,/^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(v.reads)&&v.reads>=2&&v.reads<=6);
  }
  return values;
}

// Only use this projection after format, byte pins and clocks have been checked.
export function fromLedger(bytes:Buffer){
  assert.ok(bytes.length<=32*1024*1024&&bytes.at(-1)===10);
  const [header,...raw]=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,-1)).split('\n').map(parseUniqueJson);
  assert.deepEqual(header.sources,paths);
  if(raw.at(-1)?.complete===true)raw.pop();
  let adapters=0,jobs=0;
  const map=new Map<number,Line>();
  for(const [i,r] of raw.entries()){
    assert.equal(r.index,i);
    const source=i%paths.length;
    assert.equal(r.source,source);
    const reads=(r.adapters-adapters)-(r.counts.reads-jobs);
    const line={source,report:r.result as string,reads};
    if(map.has(source))assert.deepEqual(line,map.get(source));
    map.set(source,line);
    adapters=r.adapters;jobs=r.counts.reads;
  }
  return ordered([...map.values()]);
}
export function compareReports(reference:Line[],bytes:Buffer,strict:boolean){
  const list=fromLedger(bytes);
  const current=ordered(reference);
  const matching=list.filter((r,i)=>current[i]!.report===r.report).length;
  const sameReads=list.filter((r,i)=>current[i]!.reads===r.reads).length;
  if(strict){
    assert.equal(matching,paths.length,'Fresh successful report differs from current service trial');
    assert.equal(sameReads,paths.length,'Tool read count differs from current service trial');
  }
  return {reports:paths.length,matching,sameReads};
}

export async function freshReports(fetcher:typeof fetch=fetch){
  const server=createAppServer({contextTokenCounter:await localTokenizer()});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const addr=server.address();assert.ok(addr&&typeof addr==='object');
    const base='http://127.0.0.1:'+addr.port;
    const ids=new Set<string>(),runs=new Set<string>(),seen=new Set<string>();
    async function api(path:string,body?:unknown,headers:Record<string,string>={},status=200){
      const r=await fetcher(base+path,{body:JSON.stringify(body),method:body?'POST':'GET',
        signal:AbortSignal.timeout(12000),redirect:'error',headers:{'Content-Type':'application/json',...headers}});
      const id=r.headers.get('x-request-id');
      assert.ok(id&&!ids.has(id));ids.add(id);
      assert.equal(r.status,status);
      return r.json();
    }
    const out:Line[]=[];
    let calls=0;
    for(const [source,route] of paths.entries()){
      const input=await api('/api/datasets/'+route);
      const {inputVersion}=await api('/api/datasets/validate',input);
      assert.equal(inputVersion,versionOf(input));assert.ok(!seen.has(inputVersion));seen.add(inputVersion);
      const header={'X-Input-Version':inputVersion};
      const direct=await api('/api/diagnose-dataset',input,header);
      assert.equal(direct.inputVersion,inputVersion);
      assert.equal(direct.report.inputVersion,inputVersion);
      assert.deepEqual(direct.report.diagnosisCase,input.diagnosisCase);
      const after=await api('/api/operations');
      const reads=after.adapters.calls-calls;
      assert.equal(after.direct.completed,source+1);
      assert.equal(reads,direct.report.queriedMetrics.length);
      calls=after.adapters.calls;
      const task=await api('/api/runs',input,{...header,'Idempotency-Key':randomUUID(),'X-Run-Policy':'fresh'},202);
      assert.match(task.runId,/^run-[0-9a-f-]{36}$/);
      const path='/api/runs/'+task.runId;
      assert.equal(task.statusUrl,path);
      assert.equal(task.inputVersion,inputVersion);
      assert.ok(!task.replayed&&!runs.has(task.runId));runs.add(task.runId);
      let run=await api(path);
      for(let j=0;j<150&&['running','queued'].includes(run.status);j++){
        await pause(20);run=await api(path);
      }
      assert.equal(run.runId,task.runId);assert.equal(run.status,'completed');
      assert.equal(run.inputVersion,inputVersion);
      assert.equal(run.integrity.verified,reads);assert.equal(run.integrity.rejected,0);
      assert.equal(run.progress.reads,reads);assert.equal(run.readTrail.entries.length,reads);
      assert.ok(run.readTrail.entries.every((x:any)=>x.state==='verified'&&x.route==='index'));
      const downloaded=await api(path+'/report');
      assert.deepEqual(downloaded,run.report);
      const {runId,...report}=downloaded;
      assert.equal(task.runId,runId);assert.deepEqual(report,direct.report);
      assert.deepEqual(direct.dashboard,run.dashboard);
      const reply=await api('/api/assistant/messages',{runId,message:'主要证据有哪些？'});
      assert.equal(reply.runId,runId);assert.equal(reply.inputVersion,inputVersion);
      assert.ok(reply.referenceIds.every((id:string)=>report.context.items.some((item:any)=>item.id===id)));
      const total=await api('/api/operations');
      assert.equal(total.counts.completed,source+1);
      assert.equal(total.adapters.calls-calls,reads);
      calls=total.adapters.calls;
      out.push({source,report:digest(direct.report),reads});
    }
    assert.ok((await server.shutdown()).drained);
    return ordered(out);
  }finally{await server.shutdown()}
}
if(import.meta.main){
  const [path,...other]=process.argv.slice(2);
  if(!path||other.length)throw Error('Supply a complete log to compare its successful reports only');
  const comparison=compareReports(await freshReports(),await readFile(path),false);
  console.log('Report comparison only, does not certify the full trial',comparison);
}
