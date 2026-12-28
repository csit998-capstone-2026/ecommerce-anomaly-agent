import assert from 'node:assert/strict';
import {hash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {createAppServer} from '../src/server.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {publicReplay} from '../src/experiments/public-replay.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import type {BusinessDataset} from '../src/data/json-tools.ts';
import {matchesTask,samePublication,publicSnapshot,pairTopics,comparisonMessage,alignedPair} from '../web/runtime-ui.js';
import {applicationHash} from './browser-rehearsal.ts';
import {casesFor} from './market/generate.ts';
import {confirmationData} from './confirmation.ts';
import {saveOnce} from './market-study.ts';

type Family='market'|'historical'|'public';
type Group={family:Family;items:(BusinessDataset|string)[]};
type Ticket={family:Family;data:BusinessDataset;version:string;keys:string[];runId:string};
const root=new URL('../',import.meta.url);
const output=new URL('eval/results/workbench-study.json',root);
const digest=(obj:unknown)=>hash('sha256',JSON.stringify(obj));
const scopes=['market','historical','public'];
const blank=()=>({runs:0,replayed:0,shared:0,receipts:0,expired:0,conflicts:0,reads:0,isolated:0,rechecked:0,repeats:0,
  checked:0,screened:0,pairs:0,none:0,one:0,both:0,counter:0});
type Totals=ReturnType<typeof blank>;
function add(target:Totals,part:Totals){
  for(const key of Object.keys(target) as (keyof Totals)[])target[key]+=part[key];
}
export async function selection():Promise<Group[]>{
  const market=Array.from({length:96},(_,i)=>casesFor('confirmation',i).map(x=>x.input)).flat();
  const historical=confirmationData().inputs;
  const catalog=await publicReplay();
  const ids=catalog.public.rows.map((r:{id:string})=>r.id);
  assert.deepEqual([market.length,historical.length,ids.length],[1248,288,60]);
  return [{family:'market',items:market},{family:'historical',items:historical},{family:'public',items:ids}];
}
function checkViews(done:any,version:string){
  const {runId,dashboard:b}=done;
  const safe=(dashboard:any)=>matchesTask(runId,{...done,dashboard},version);
  assert.ok(safe(b),'A valid dashboard was isolated: '+version);
  assert.ok(b.series.length&&b.sources.length&&b.causes.length===4);
  const changes=[
    {...b,causes:b.causes.toReversed()},
    {...b,series:b.series.slice(1)},
    {...b,sources:[{...b.sources[0],records:b.sources[0].records+1},...b.sources.slice(1)]},
    {...b,run:{...b.run,queryCount:b.run.queryCount+1}},
  ];
  for(const changed of changes)assert.equal(safe(changed),false,'Accepted mismatched response: '+version);
  return changes.length;
}
async function signature(){
  const files=['scripts/workbench-study.ts','scripts/market/generate.ts','specs/002-operator-reliability/workbench-study.md',
    'e2e/workbench-study.test.ts','data/uci-replay/daily.csv'];
  const sources=await Promise.all(files.map(async file=>[file,hash('sha256',await readFile(new URL(file,root)))]));
  return {application:await applicationHash(),sources:Object.fromEntries(sources)};
}

// Read the complete response before failing a probe; siblings finish before a new wave starts.
async function together<T>(work:Promise<T>[]):Promise<T[]>{
  const results=await Promise.allSettled(work);
  const failure=results.find(r=>r.status==='rejected');
  if(failure)throw failure.reason;
  return results.map(r=>(r as PromiseFulfilledResult<T>).value);
}
export async function exercise(samples:Group[],request:typeof fetch=fetch){
  assert.ok(samples.length>0&&new Set(samples.map(g=>g.family)).size===samples.length);
  for(const g of samples)assert.ok(scopes.includes(g.family)&&g.items.length>0&&g.items.length%2===0);
  const versions=new Set<string>(),requests=new Set<string>(),jobs=new Set<string>();
  const batchesInMemory:Ticket[][]=[];
  const totals=blank(),groups:{family:Family;totals:Totals;batches:string[]}[]=[];
  const server=createAppServer({contextTokenCounter:await localTokenizer()});
  server.listen(0,'127.0.0.1');
  try{
    await once(server,'listening');
    const address=server.address();assert.ok(address&&typeof address==='object');
    const base='http://127.0.0.1:'+address.port;
    async function api(path:string,body?:unknown,headers:Record<string,string>={},status=200){
      const response=await request(base+path,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),
        headers:{'Content-Type':'application/json',...headers},signal:AbortSignal.timeout(15_000),redirect:'error'});
      const value=await response.json(),id=response.headers.get('x-request-id');
      assert.equal(response.status,status,path+' '+response.status+' '+(value.code??''));
      assert.ok(id&&!requests.has(id),'Missing or repeated request ID');requests.add(id);
      return value;
    }
    const post=(t:Ticket,key:string,status=202)=>api('/api/runs',t.data,
      {'Idempotency-Key':key,'X-Input-Version':t.version,'X-Run-Policy':'reuse'},status);
    const receipt=(t:Ticket,key:string,status=200)=>api('/api/runs/receipt',
      {intentVersion:t.version},{'Idempotency-Key':key},status);

    async function issue(item:BusinessDataset|string,family:Family):Promise<Ticket>{
      assert.equal(typeof item==='string',family==='public');
      if(typeof item==='string')assert.match(item,/^\d{5}[A-Z]{0,2}$/);
      const data:BusinessDataset=typeof item==='string'?await api('/api/datasets/uci/'+item):item;
      if(typeof item==='string')assert.equal(data.diagnosisCase.skuId,item);
      const version=versionOf(data);
      assert.ok(!versions.has(version),'Repeated input version');versions.add(version);
      const accepted=await api('/api/datasets/validate',data);
      assert.equal(accepted.inputVersion,version);assert.equal(publicSnapshot(accepted),family==='public');
      const keys=[randomUUID(),randomUUID()];
      const t:Ticket={family,data,version,keys,runId:''};
      const a=await together([post(t,keys[0]),post(t,keys[0]),post(t,keys[1])]);
      const runId=a[0].runId;
      assert.match(runId,/^run-[0-9a-f-]{36}$/);
      assert.ok(!jobs.has(runId));jobs.add(runId);
      assert.deepEqual([a[0].replayed,a[1].replayed].sort(),[false,true]);
      assert.equal(a[2].replayed,false);
      assert.equal(a.filter(x=>x.reuse==='active'||x.reuse==='report').length,1);
      for(const result of a)assert.deepEqual([result.runId,result.inputVersion,result.statusUrl],
        [runId,version,'/api/runs/'+runId]);
      return {...t,runId};
    }

    async function expired(t:Ticket){
      const path='/api/runs/'+t.runId;
      const calls=t.keys.flatMap(k=>[receipt(t,k,410),post(t,k,410)]);
      const responses=await together([...calls,api(path+'/report',undefined,{},404),
        api('/api/assistant/messages',{runId:t.runId,message:'销量变化如何？'},{},404)]);
      for(const r of responses.slice(0,4))assert.equal(r.code,'KEY_EXPIRED');
      for(const r of responses)assert.ok(!r.runId&&!r.report&&!r.answer);
    }

    async function audit(t:Ticket,other:Ticket,summary:Totals){
      const {runId,version,keys,data}=t,path='/api/runs/'+runId;
      const conflict=await post(other,keys[0],409);
      assert.equal(conflict.code,'KEY_CONFLICT');summary.conflicts++;
      let done=await api(path);
      for(let i=0;i<200&&['queued','running'].includes(done.status);i++){
        await delay(20);done=await api(path);
      }
      assert.equal(done.status,'completed');
      assert.equal(done.runId,runId);assert.equal(done.inputVersion,version);
      assert.deepEqual(done.report.diagnosisCase,data.diagnosisCase);
      assert.equal(publicSnapshot(done),t.family==='public');
      const declaration=done.sourceDeclaration;
      assert.deepEqual([declaration.synthetic,declaration.provenance,declaration.authenticated],
        [data.synthetic??null,data.provenance??null,false]);
      assert.equal(done.progress.reads,done.report.queriedMetrics.length);
      assert.equal(done.integrity.unresolved,0);
      summary.reads+=done.progress.reads;
      const repeats=done.progress.reads-new Set(done.report.queriedMetrics).size;
      if(repeats>0){summary.rechecked++;summary.repeats+=repeats}
      summary.isolated+=checkViews(done,version);
      const [first,second,download]=await together([receipt(t,keys[0]),receipt(t,keys[1]),api(path+'/report')]);
      for(const binding of [first,second]){
        assert.deepEqual(binding,{kind:'diagnosis',runId,inputVersion:version,intentVersion:version,status:'completed'});
        summary.receipts++;
      }
      assert.deepEqual(download,done.report);
      const topics=pairTopics(done.dashboard);
      const prompts=[];
      if(done.report.verification.screening){assert.deepEqual(topics,[]);summary.screened++}
      else{
        assert.equal(topics.length,4);summary.checked++;
        for(let i=0;i<3;i++)for(let j=i+1;j<4;j++)prompts.push([topics[i],topics[j]]);
      }
      const answers=await together(prompts.map(async pair=>{
        const message=comparisonMessage(pair);
        const reply=await api('/api/assistant/messages',{runId,message});
        assert.deepEqual([reply.mode,reply.runId,reply.inputVersion],['local-report',runId,version]);
        assert.ok(typeof reply.answer==='string'&&reply.answer.trim());
        assert.ok(alignedPair(pair,reply),'Mismatched topic pair: '+version+' '+message);
        const ids=reply.referenceIds;
        assert.ok(!alignedPair(pair,{...reply,referenceIds:ids.length?ids.slice(1):['missing']}));
        const visible=pair.filter(x=>x.yes.length||x.no.length).length;
        summary[visible===2?'both':visible===1?'one':'none']++;
        if(pair.some(x=>x.no.length))summary.counter++;
        summary.pairs++;
        return [message,ids,reply.answer];
      }));
      const last=await api(path);
      assert.ok(matchesTask(runId,last,version)&&samePublication(done,last));
      summary.runs++;summary.replayed++;summary.shared++;
      const {runId:ignored,...facts}=download;
      return digest([version,facts,answers]);
    }

    for(const {family,items} of samples){
      const group={family,totals:blank(),batches:[] as string[]};
      groups.push(group);
      for(let i=0;i<items.length;i+=2){
        const wave=await together(items.slice(i,i+2).map(v=>issue(v,family)));
        const hashes=await together(wave.map((t,n)=>audit(t,wave[1-n],group.totals)));
        group.batches.push(digest(hashes));
        batchesInMemory.push(wave);
        if(batchesInMemory.length>10){
          // Attribute protected retries to the family of the two evicted versions.
          const old=batchesInMemory.shift()!;
          await together(old.map(expired));
          const owner=groups.find(g=>g.family===old[0].family);
          assert.ok(owner);
          owner.totals.expired+=old.length;
        }
      }
    }
    for(const g of groups)add(totals,g.totals);
    const ops=await api('/api/operations');
    const {counts:c,receipts:r,sharing:s,keys,adapters,http}=ops;
    const n=totals.runs,removed=Math.max(0,n-20);
    assert.deepEqual([jobs.size,versions.size,totals.expired],[n,n,removed]);
    assert.deepEqual([c.accepted,c.completed,c.replayed,s.activeJoins+s.reportJoins,c.conflicts],[n,n,n,n,n]);
    assert.deepEqual([c.expiredKeys,c.evictions,r.found,r.gone],[2*removed,removed,2*n,2*removed]);
    assert.deepEqual([c.reads,adapters.calls,adapters.active],[totals.reads,totals.reads,0]);
    assert.deepEqual([keys.retained,keys.protected,keys.reclaimed],[2*(n-removed),2*removed,0]);
    assert.deepEqual([http.counts.total,http.counts.active,http.counts.rejected],[requests.size-1,0,n+6*removed]);
    assert.equal(http.counts.total,http.counts.responded+http.counts.rejected);
    assert.equal(totals.isolated,n*4);
    assert.equal(totals.pairs,(n-totals.screened)*6);
    assert.equal(totals.pairs,totals.none+totals.one+totals.both);
    assert.equal(c.cancelled+c.failed+c.rejected+http.counts.failed+http.counts.disconnected,0);
    assert.ok((await server.shutdown()).drained);
    return {totals,groups};
  }finally{await server.shutdown()}
}

if(import.meta.main){
  const mode=process.argv[2];
  assert.ok(process.argv.length===3&&['--record','--check'].includes(mode!));
  const source=await signature();
  const audit=await exercise(await selection());
  assert.deepEqual(await signature(),source);
  const result={version:'workbench-2',source,...audit};
  if(mode==='--record')await saveOnce(output,result);
  else assert.equal(hash('sha256',await readFile(output)),hash('sha256',JSON.stringify(result)+'\n'));
  console.log(mode,audit.totals,digest(result));
}
