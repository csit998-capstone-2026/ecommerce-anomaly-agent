/** A complete client talking to its own local demo service. No account or merchant data. */
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createAppServer} from '../src/server.ts';
import {localTokenizer} from '../src/experiments/replay.ts';

export async function rehearse(request:typeof fetch=fetch){
  const server=createAppServer({contextTokenCounter:await localTokenizer()});
  const calls:{step:string;status:number;id:string}[]=[];
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const address=server.address();
    assert.ok(address&&typeof address==='object');
    const base='http://127.0.0.1:'+address.port;

    async function call(step:string,path:string,body?:unknown,headers:Record<string,string>={},status=200){
      try{
        const r=await request(base+path,{
          method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...headers},
          body:JSON.stringify(body),signal:AbortSignal.timeout(5000),redirect:'error',
        });
        const id=r.headers.get('x-request-id');
        assert.ok(id&&/^[\da-f-]{36}$/.test(id)&&!calls.some(c=>c.id===id));
        calls.push({step,status:r.status,id});
        assert.equal(r.status,status);
        return await r.json();
      }catch(cause){throw Error('接口演练未完成 · '+step,{cause})}
    }
    async function finished(runId:string,version:string){
      for(let n=0;n<160;n++){
        const run=await call('读取任务','/api/runs/'+runId);
        assert.equal(run.runId,runId);
        assert.equal(run.inputVersion,version);
        if(run.status==='completed')return run;
        assert.ok(['queued','running'].includes(run.status),'任务状态异常');
        await delay(40);
      }
      throw Error('任务等待超时');
    }
    async function lookup(key:string,intentVersion:string,id:string,version:string){
      const receipt=await call('核对回执','/api/runs/receipt',{intentVersion},{'Idempotency-Key':key});
      assert.equal(receipt.runId,id);
      assert.equal(receipt.inputVersion,version);
      assert.equal(receipt.intentVersion,intentVersion);
    }
    async function ask(run:Awaited<ReturnType<typeof finished>>){
      const {referenceIds,mode,answer}=await call('核对报告问答','/api/assistant/messages',
        {message:'主要证据有哪些？',runId:run.runId});
      assert.ok(answer&&mode==='local-report'&&Array.isArray(referenceIds));
      for(const id of referenceIds){
        assert.ok(run.report.evidence.some((e:{evidenceId:string})=>e.evidenceId===id),'引用缺失');
      }
      return {count:referenceIds.length,answer};
    }
    const dataset=await call('载入合成示例','/api/datasets/examples/gap');
    assert.equal(dataset.synthetic,true);
    const {inputVersion}=await call('预检','/api/datasets/validate',dataset);
    const key=randomUUID();
    const version={'X-Input-Version':inputVersion};
    const submit=()=>call('同键并发提交','/api/runs',dataset,{...version,'Idempotency-Key':key},202);
    const [a,b]=await Promise.all([submit(),submit()]);
    assert.equal(a.runId,b.runId);
    assert.deepEqual([a.replayed,b.replayed].sort(),[false,true]);
    await lookup(key,inputVersion,a.runId,inputVersion);
    const first=await finished(a.runId,inputVersion);
    assert.equal(first.outcome,'uncertain');
    const {demo,slots}=first.supplementPlan;
    assert.equal(slots.length,1);
    const gap=slots[0].observedDate+'/'+slots[0].metric;
    assert.equal(gap,'2024-11-04/price');
    assert.equal(demo.entries[0].value,415);
    const initialAnswer=await ask(first);

    const path='/api/runs/'+first.runId+'/supplements';
    const preview=await call('预览补查',path+'/preview',demo,version);
    const reviewKey=randomUUID();
    const headers={...version,'X-Revision-Version':preview.inputVersion,'Idempotency-Key':reviewKey};
    // Changing a value after preview must fail before creating any job or binding this key.
    const altered=structuredClone(demo);
    altered.entries[0].value++;
    const rejected=await call('拦截版本变化',path,altered,headers,412);
    assert.equal(rejected.code,'REVISION_CHANGED');
    assert.equal((await call('核对预览未新增任务','/api/runs')).count,1);
    const child=await call('确认补查',path,demo,headers,202);
    assert.notEqual(child.runId,first.runId);
    assert.equal(child.replayed,false);
    const second=await finished(child.runId,preview.inputVersion);
    assert.equal(second.report.revision.parentRunId,first.runId);
    assert.equal(second.report.revision.parentVersion,inputVersion);
    assert.equal(second.supplementPlan.total,0);
    assert.equal(second.outcome,'investigate');
    const firstCause=second.report.verification.initialCause??second.report.ranking[0]?.cause;
    assert.equal(firstCause,'conversion_decline');
    const saved=await call('同键重试',path,demo,headers,202);
    assert.equal(saved.runId,second.runId);
    assert.equal(saved.replayed,true);
    await lookup(reviewKey,preview.intentVersion,child.runId,preview.inputVersion);
    assert.deepEqual(await call('核对原报告','/api/runs/'+first.runId+'/report'),first.report);
    const revisedAnswer=await ask(second);
    assert.notEqual(revisedAnswer.answer,initialAnswer.answer);
    assert.ok(revisedAnswer.count>0);
    const {counts,receipts,adapters}=await call('核对服务计数','/api/operations');
    const {accepted,completed,replayed,preconditionFailed,revisions,reads}=counts;
    assert.deepEqual([accepted,completed,replayed,receipts.found,preconditionFailed,revisions],[2,2,2,2,1,1]);
    assert.ok(reads>0);
    assert.equal(reads,first.progress.reads+second.progress.reads,'任务读取次数不符');
    assert.equal(adapters.calls,reads,'实际来源读取次数与两次诊断不符');
    const {drained}=await server.shutdown();
    assert.equal(drained,true);
    return {synthetic:true,before:first.outcome,after:second.outcome,gap,firstCause,accepted,completed,replayed,
      receipts:receipts.found,preconditionFailed,revisions,reads,adapterCalls:adapters.calls,originalUnchanged:true,references:revisedAnswer.count,drained,calls};
  }finally{await server.shutdown()}
}

if(import.meta.main){
  if(process.argv.length>3||(process.argv[2]&&process.argv[2]!=='--json'))throw Error('可选参数只有 --json');
  try{
    const r=await rehearse();
    if(process.argv[2])console.log(JSON.stringify(r,null,2));
    else{
      console.log('本机接口演练 · 合成数据');
      console.log('1. 两次并发提交同一请求，只创建一个任务。');
      console.log('2. 11 月 4 日缺价格，先暂缓判断。预览后改动数值，服务返回 412，任务数仍为 1。');
      console.log('3. 确认示例价格 415 元后，优先排查转化下降。原报告保持不变。');
      console.log('4. 复核报告问答可追溯到 '+r.references+' 条证据。');
      console.log('完成 '+r.completed+' 个任务，复用 '+r.replayed+' 次，回执匹配 '+r.receipts+' 次，读取 '+r.reads+' 次。');
      console.log('临时服务已关闭。用 --json 可查看本次各步请求编号和状态码。');
    }
  }catch(e){console.error(e instanceof Error?e.message:'演练失败');process.exitCode=1}
}
