import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import type {Cause,Metric} from '../src/domain/contracts.ts';
import {diagnoseWithTools,type DiagnosisReport} from '../src/agent/diagnose.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {predatesObservedDay} from '../src/algorithms/daily-observations.ts';
import {businessOutcome} from '../src/runtime/business-state.ts';
import {sameSnapshot} from '../src/runtime/publication.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {LocalError,privateFile,verifiedReport} from './local-report-file.ts';
import {casesFor} from './market/generate.ts';
import {prepareNote,questions,budgets,methods,label} from './inquiry/compare.ts';

type Input=DiagnosisReport & {inputVersion:string;runId?:string};
type Counter=(s:string)=>number;
const depends:Record<Cause,Metric[]>={traffic_decline:['visitors'],stockout:['stock_on_hand'],
  conversion_decline:['visitors','paid_orders'],price_or_promotion_change:['price','promotion_active']};
const metricName:Record<Metric,string>={stock_on_hand:'可售库存',visitors:'访客',paid_orders:'支付订单',
  price:'售价',promotion_active:'促销状态',units_sold:'销量'};
const labels={general:'整份报告优先',filtered:'先过滤再排序',cheap:'短句优先',free:'按题选句',kept:'按题保留原引用'};

export function noteData(r:Input,count:Counter){
  const query=prepareNote(r,count);
  const screened=!!r.verification.screening;
  const eligible=new Set(screened?[]:r.context.items.map(x=>x.id));
  const available=r.evidence.filter(e=>eligible.has(e.evidenceId));
  const included=new Set(available.flatMap(e=>e.observationIds));
  const index=new Map(r.observations.map((o,i)=>[o.observationId,i+1]));
  const points=r.observations.flatMap((o,i)=>included.has(o.observationId)?[{
    row:i+1,day:o.observedDate,metric:metricName[o.metric],value:o.value,status:o.status,
    stale:predatesObservedDay(o),undated:o.status==='ok'&&o.sourceUpdatedAt===null,
  }]:[]);
  const facts=Object.fromEntries(available.map(e=>[e.evidenceId,{cause:e.cause,
    against:e.polarity==='contradicts',text:e.explanation,cost:count(e.explanation),event:e.eventDay,drop:e.salesDropDay,
    rows:e.observationIds.map(id=>index.get(id)!).sort((a,b)=>a-b)}]));
  function gap(c:Cause){
    if(screened)return 'screened';
    if(available.some(e=>e.cause===c))return 'ready';
    if(r.evidence.some(e=>e.cause===c))return 'hidden';
    if(depends[c].some(m=>!r.queriedMetrics.includes(m)))return 'unread';
    return 'missing';
  }
  const cards=questions.map(({topics,text},i)=>{
    const sources=budgets.map(budget=>query(i,budget));
    const gaps=topics.map(gap);
    const views=sources.map(v=>{
      const {kept,general}=v.cells;
      const directions=(ids:string[])=>new Set(ids.map(id=>facts[id]!.cause)).size;
      const possible=new Set(v.visible.map(id=>facts[id]!.cause)).size;
      const ready=(ids:string[],miss:Cause[])=>directions(ids)===possible&&!miss.length;
      const next=ready(kept.refs,kept.missingOpposition)?null:sources.find(x=>
        x.limit>v.limit&&ready(x.cells.kept.refs,x.cells.kept.missingOpposition)&&
        kept.refs.every(id=>x.cells.kept.refs.includes(id)));
      // Cost of keeping the entire current note while adding one objection per missing topic.
      const counterTotal=kept.missingOpposition.reduce((sum,cause)=>sum+Math.min(...v.visible
        .map(id=>facts[id]!).filter(f=>f.cause===cause&&f.against).map(f=>f.cost)),kept.tokens);
      const counterExtra=Math.max(0,counterTotal-v.limit);
      const added=kept.refs.filter(id=>!general.refs.includes(id));
      const comparison=methods.map(key=>{
        const cell=v.cells[key];
        return {label:labels[key],tokens:cell.tokens,directions:directions(cell.refs),
          counter:cell.refs.filter(id=>facts[id]!.against).length,lost:general.refs.filter(id=>!cell.refs.includes(id)).length};
      });
      return {budget:v.limit,counterExtra,extra:v.extra,minimum:v.minimum,refs:kept.refs,added,tokens:kept.tokens,answer:kept.answer,
        opposition:kept.missingOpposition,upgrade:next?.limit??null,comparison};
    });
    return {topics,text,gaps,views,unread:topics.map(c=>depends[c].filter(m=>!r.queriedMetrics.includes(m)).map(m=>metricName[m]))};
  });
  const c=r.diagnosisCase;
  const outcome=businessOutcome(r);
  const decision={normal:'日均销量未达到异常下降门槛。',incomparable:'两期销量暂不可比，先核对销量和日期。',
    joint:'访客与支付转化同期下降，无法区分唯一主因。',uncertain:'证据不足，暂缓归因。',
    investigate:'原报告建议优先核对'+(r.ranking[0]?label[r.ranking[0].cause]:'经营记录')+'。'}[outcome];
  return {task:r.runId??null,version:r.inputVersion,example:!r.runId,synthetic:r.synthetic,screened,decision,
    sku:c.skuId,store:c.storeId,before:c.baselineWindow,after:c.anomalyWindow,topics:label,cards,facts,points};
}

export async function demoNote(){
  // Same generator and no extra reads. A local example has no HTTP job identity.
  const {input}=casesFor('confirmation',1)[5]!;
  const count=await localTokenizer(),inputVersion=versionOf(input);
  const report=await diagnoseWithTools(input.diagnosisCase,createSnapshotReadTools(input,inputVersion),
    {synthetic:true,provenance:input.provenance,contextTokenCounter:count});
  assert.ok(sameSnapshot(input,report,count));
  return noteData({...report,inputVersion},count);
}

const source=(file:string)=>readFileSync(new URL('../docs/question-review/'+file,import.meta.url),'utf8').trim().replaceAll('\r\n','\n');
export function renderNote(doc:ReturnType<typeof noteData>){
  const data=JSON.stringify(doc).replaceAll('<','\\u003c');
  const script=source('review.js').replace('/* NOTE_DATA */null',()=>data),style=source('review.css');
  return source('template.html')
    .replace('@@JS_HASH@@',()=>hash('sha256',script,'base64'))
    .replace('@@CSS_HASH@@',()=>hash('sha256',style,'base64'))
    .replace('@@CSS@@',()=>style).replace('@@SCRIPT@@',()=>script)+'\n';
}
async function main(args:string[]){
  const [input,output]=args;
  if(args.length===1&&input==='--check'){
    const instance=renderNote(await demoNote());
    assert.ok(instance===await readFile(new URL('../offline/question-review.html',import.meta.url),'utf8'));
    console.log('离线示例与当前复算一致。');
    return;
  }
  if(!input||!output||args.length!==2||!output.toLowerCase().endsWith('.html'))throw new LocalError(
    '请指定完整报告和新页面路径，例如 npm run review:questions -- 报告.json 交接.html');
  let data:ReturnType<typeof noteData>;
  if(input==='--demo')data=await demoNote();
  else{
    const {report,count}=await verifiedReport(input);
    data=noteData(report,count);
  }
  await privateFile(output,renderNote(data));
  console.log('已生成离线复核页。页面含商品、日期和可引用观测，仅供授权人员查阅。');
}
if(import.meta.main)main(process.argv.slice(2)).catch(e=>{
  console.error(e instanceof LocalError?e.message:'无法核对报告或生成文件，请检查输入格式、版本与输出位置。');
  process.exitCode=1;
});
