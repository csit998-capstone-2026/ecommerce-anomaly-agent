import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createAppServer} from '../../src/server.ts';
import type {BusinessDataset} from '../../src/data/json-tools.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import {localTokenizer} from '../../src/experiments/replay.ts';
import {fixedReview,type Audit} from './controller.ts';
import {outcome} from './measure.ts';

const fields={units_sold:'u',visitors:'v',stock_on_hand:'s',paid_orders:'o',promotion_active:'m',price:'p'};
const names={u:'销量',v:'访客',s:'库存',o:'支付订单',m:'促销',p:'价格'};
export function describe(sequence:string){
  return [...sequence].map(key=>names[key as keyof typeof names]).join(' → ');
}

async function isolate(data:BusinessDataset,mode:'existing'|'project',request:typeof fetch){
  const entries:Audit[]=[];
  const setup=fixedReview(mode,note=>entries.push(note));
  const server=createAppServer({...setup,contextTokenCounter:await localTokenizer()});
  server.listen(0,'127.0.0.1');
  try{
    await once(server,'listening');
    const address=server.address();
    assert.ok(address&&typeof address!=='string');
    const base='http://127.0.0.1:'+address.port;
    async function call(path:string,body?:unknown,headers:Record<string,string>={},code=200){
      const res=await request(base+path,{method:body===undefined?'GET':'POST',redirect:'error',
        headers:{'content-type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body),
        signal:AbortSignal.timeout(12000)});
      assert.equal(res.status,code);
      return res.json();
    }
    const validation=await call('/api/datasets/validate',data);
    const version=versionOf(data);
    assert.ok(validation.valid&&validation.inputVersion===version);
    const reuse={'Idempotency-Key':randomUUID()};
    const submit=()=>call('/api/runs',data,{...reuse,'X-Input-Version':version},202);
    const [a,b]=await Promise.all([submit(),submit()]);
    assert.match(a.runId,/^run-[a-f0-9-]{36}$/);
    const id=a.runId,path='/api/runs/'+id;
    for(const ticket of [a,b]){
      assert.equal(ticket.runId,id);assert.equal(ticket.inputVersion,version);assert.equal(ticket.statusUrl,path);
    }
    assert.deepEqual([a.replayed,b.replayed].sort(),[false,true]);
    const receipt=await call('/api/runs/receipt',{intentVersion:version},reuse);
    assert.deepEqual([receipt.runId,receipt.inputVersion,receipt.intentVersion],[id,version,version]);
    let job=await call(path);
    for(let n=0;n<300&&['queued','running'].includes(job.status);n++){
      await delay(20);job=await call(path);
    }
    assert.deepEqual([job.status,job.runId,job.inputVersion],['completed',id,version]);
    const report=await call(path+'/report');
    assert.deepEqual(job.report,report);
    const {runId,inputVersion,...content}=report;
    assert.deepEqual([runId,inputVersion],[id,version]);
    const reply=await call('/api/assistant/messages',{message:'主要证据有哪些？',runId:id});
    assert.deepEqual([reply.runId,reply.inputVersion,reply.mode],[id,version,'local-report']);
    const ids=new Set<string>(report.context.items.map((r:{id:string})=>r.id));
    assert.ok(reply.answer&&Array.isArray(reply.referenceIds)&&reply.referenceIds.every((ref:string)=>ids.has(ref)));
    const {counts:c,adapters}=await call('/api/operations');
    const metrics=report.queriedMetrics as Array<keyof typeof fields>;
    const sequence=metrics.map(k=>fields[k]).join('');
    const rows=metrics.reduce((total,m)=>total+report.observations.filter((r:{metric:string})=>r.metric===m).length,0);
    assert.match(sequence,/^uv[uvsomp]*$/);assert.equal(sequence.length,metrics.length);
    assert.equal(entries.length,1);
    const audit=entries[0]!;
    const blocked=Number(audit.halted!==null);
    assert.deepEqual([c.completed,c.accepted,c.replayed,c.failed,c.blocked,job.progress.blocked],[1,1,1,0,blocked,blocked]);
    const reads=sequence.length;
    assert.deepEqual([c.reads,job.progress.reads,adapters.calls,job.integrity.checked,job.integrity.unresolved],
      [reads,reads,reads,reads,0]);
    return {...outcome(content),answer:reply.answer,refs:reply.referenceIds as string[],...audit,sequence,rows,
      receipt:{completed:c.completed,accepted:c.accepted,replayed:c.replayed,calls:adapters.calls,
        checked:job.integrity.checked,blocked}};
  }finally{await server.shutdown()}
}

export async function compareFile(source:BusinessDataset,request:typeof fetch=fetch){
  // One copy before the first await. Never load the file twice to build a comparison.
  const data=structuredClone(source);
  const a=await isolate(data,'existing',request);
  const b=await isolate(data,'project',request);
  assert.ok(a.sequence.startsWith(b.sequence));
  assert.deepEqual([a.view,a.decision,a.answer,a.refs],[b.view,b.decision,b.answer,b.refs]);
  const saved=a.sequence.length-b.sequence.length;
  assert.equal(saved,b.saved);assert.ok(a.rows>=b.rows);
  const compact=({sequence,rows,checks,steps,receipt}:typeof a)=>({sequence,rows,checks,steps,receipt});
  return {existing:compact(a),project:compact(b),saved,removed:a.rows-b.rows,decision:a.decision};
}

export function formatComparison(r:Awaited<ReturnType<typeof compareFile>>){
  const line=(name:string,v:typeof r.existing)=>name+'　'+v.receipt.calls+' 次，'+v.rows+' 行　'+describe(v.sequence);
  return [
    '固定报表复查实验 · 单次本地快照 · 只读 · 最多补查 4 次',
    '仅对本次文件生效。实时数据与补交的新版本需要重新核对。',
    line('原方案',r.existing),line('推演后',r.project),
    '经营内容、主要证据问答和引用一致。两组分别提交两次，各有一次复用，回执和报告对应同一任务。',
    '少读 '+r.saved+' 次，共 '+r.removed+' 行。额外检查 '+r.project.checks+' 次，推演 '+r.project.steps+' 步。',
    r.saved?'重复读取未执行。若证据不足，请向来源方核实后补交原始记录。':'没有可安全省去的重复读取。',
    '只比较实际读取。推演需要计算，未评估时延。'
  ].join('\n');
}
