import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {createAppServer} from '../../src/server.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import {diagnoseWithTools} from '../../src/agent/diagnose.ts';
import {localTokenizer} from '../../src/experiments/replay.ts';
import {plan,provider,modes,slots,type Registration,type Condition,type Phase,type Mode} from './plan.ts';
import {auditCalls,auditReport,blank,prompts,checkLedger,type Totals} from './check.ts';

type Finished=ReturnType<typeof auditCalls>&Partial<ReturnType<typeof auditReport>>;
export type Pair={id:string;mode:Mode;local:Finished;restart?:[Finished,Finished]};
const same=(a:Finished,b:Finished)=>{
  for(const key of ['business','decision','accepted','tokens','context','answers','citations','joint'] as const){
    assert.deepEqual(a[key],b[key],key);
  }
};
export async function runBudget(budget:number,samples:Registration[]){
  const token=await localTokenizer();
  let active:{test:Condition;phase:Phase;version:string;api?:ReturnType<typeof provider>}|undefined;
  const server=createAppServer({
    contextTokenCounter:token,
    snapshotProvider(data,version){
      assert.ok(active&&active.version===version&&!active.api);
      active.api=provider(data,version,active.test,active.phase);
      return active.api.tools;
    },
    diagnose(scope,tools,options){
      assert.ok(active?.api);
      return diagnoseWithTools(scope,tools,{...options,contextWindowTokens:15360+budget,
        ...(active.phase==='local'?{}:{maxRepairRounds:0})});
    },
  });
  const ids=new Set<string>(),runs=new Set<string>(),counts=blank();
  server.listen(0,'127.0.0.1');
  try{
    await once(server,'listening');
    const loc=server.address();assert.ok(loc&&typeof loc==='object');
    const base='http://127.0.0.1:'+loc.port;
    async function api(path:string,body?:unknown,headers:Record<string,string>={},expect=200){
      const res=await fetch(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...headers},
        body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
      const id=res.headers.get('x-request-id');
      assert.ok(id&&!ids.has(id));ids.add(id);
      const data=await res.json();
      assert.equal(res.status,expect,path+' '+res.status);
      return data;
    }
    async function job(sample:Registration,c:Condition,phase:Phase):Promise<Finished>{
      const input=sample.input,version=versionOf(input),key=randomUUID();
      assert.ok(!active);
      active={test:c,phase,version};
      const headers={'X-Input-Version':version,'Idempotency-Key':key,'X-Run-Policy':'fresh'};
      const submit=()=>api('/api/runs',input,headers,202);
      const [a,b]=await Promise.all([submit(),submit()]);
      const {runId}=a;
      assert.equal(runId,b.runId);assert.ok(!runs.has(runId));runs.add(runId);
      assert.equal(a.inputVersion,version);assert.equal(b.inputVersion,version);
      assert.deepEqual([a.replayed,b.replayed].sort(),[false,true]);
      const path='/api/runs/'+runId;
      let run=await api(path);
      for(let n=0;['running','queued'].includes(run.status)&&n<100;n++){
        await delay(10);run=await api(path);
      }
      assert.equal(run.inputVersion,version);assert.equal(run.runId,runId);
      const receipt=await api('/api/runs/receipt',{intentVersion:version},{'Idempotency-Key':key});
      assert.equal(receipt.runId,runId);assert.equal(receipt.inputVersion,version);assert.equal(receipt.status,run.status);
      const instance=active.api;
      assert.ok(instance);assert.equal(instance.forbidden,0);
      const trace=auditCalls(c,phase,run,instance.events);
      const success=run.status==='completed';
      const code=success?200:409;
      const report=await api(path+'/report',undefined,{},code);
      const replies=await Promise.all(prompts.map(message=>api('/api/assistant/messages',{runId,message},{},code)));
      const out:Finished=trace;
      if(success){
        assert.equal(report.runId,runId);assert.equal(report.inputVersion,version);
        assert.deepEqual(report,run.report);
        assert.deepEqual(report.diagnosisCase,input.diagnosisCase);
        Object.assign(out,auditReport(report,replies,instance.events,budget,token));
        if(c.mode==='approval'){
          assert.equal(out.decision,'defer');
          assert.ok(report.trace.some((e:any)=>e.decision==='request_approval'&&e.metric===c.focus[0]));
        }else{
          assert.equal(out.decision,sample.decision);
          assert.equal(out.accepted,sample.reads);
        }
      }else{
        assert.ok(!run.report&&!run.dashboard);
        for(const err of [report,...replies]){
          assert.ok(err.error&&!err.answer&&!err.observations&&!err.referenceIds);
        }
      }
      assert.equal(instance.events.length,out.reads);
      for(const k of Object.keys(counts) as (keyof Totals)[])counts[k]+=out[k];
      active=undefined;
      return out;
    }
    const rows:Pair[]=[];
    for(const r of samples){
      const id=r.input.diagnosisCase.caseId;
      let clean:Finished|undefined;
      for(const c of plan(r)){
        try{
          const local=await job(r,c,'local');
          const pair:Pair={id,mode:c.mode,local};
          if(c.mode==='clean')clean=local;
          else if(c.mode==='scan'||c.paired){
            assert.ok(clean);same(clean,local);
            if(c.paired){
              const first=await job(r,c,'first');
              const retry=await job(r,c,'retry');
              same(local,retry);
              pair.restart=[first,retry];
            }
          }
          rows.push(pair);
        }catch(e){
          throw Error(id+' '+budget+' '+c.mode+' '+active?.phase+' '+JSON.stringify(active?.api?.events),{cause:e});
        }
      }
      checkLedger(await api('/api/operations'),counts);
    }
    assert.equal(runs.size,counts.tasks);
    assert.ok((await server.shutdown()).drained);
    return {budget,counts,rows};
  }finally{await server.shutdown()}
}

type Budget=Awaited<ReturnType<typeof runBudget>>;
export function compareBudgets(trials:Budget[]){
  assert.deepEqual(trials.map(r=>r.budget),slots);
  const ref=trials[2]!.rows;
  const key=(r:Pair)=>[r.id,r.mode,r.local.business??null,r.local.status,r.local.path,r.restart?.map(v=>v.path)??[]];
  const master=ref.map(key);
  const result=trials.map(trial=>{
    assert.deepEqual(trial.rows.map(key),master);
    const clean=trial.rows.filter(x=>x.mode==='clean');
    assert.equal(new Set(clean.map(x=>x.id)).size,clean.length);
    for(const pair of trial.rows){
      if(!trial.budget&&pair.local.citations)assert.deepEqual(pair.local.citations,[0,0,0]);
      if(pair.restart)same(pair.local,pair.restart[1]);
    }
    const canonical=ref.filter(x=>x.mode==='clean');
    const questions=prompts.map((message,i)=>{
      let available=0,lost=0,gained=0;
      for(const [j,row] of clean.entries()){
        const hit=row.local.citations![i]!>0,previous=canonical[j]!.local.citations![i]!>0;
        if(hit)available++;
        if(previous&&!hit)lost++;
        if(!previous&&hit)gained++;
      }
      return {message,available,lost,gained};
    });
    return {budget:trial.budget,questions,both:clean.filter(x=>x.local.joint).length,clean:clean.length};
  });
  return {sameBusiness:ref.length,results:result};
}
