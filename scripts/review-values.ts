import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {getEncoding} from 'js-tiktoken';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {versionOf,digestOf} from '../src/runtime/requests.ts';
import {LocalError,privateFile,readLocal,verifiedReport} from './local-report-file.ts';
import {tape,type Tape} from './value-prompt/format.ts';
import {inspect} from './source-sequence/codec.ts';
import {plan} from './source-sequence/choose.ts';
import {prepare} from './value-prompt/select.ts';
import {limits,reserve} from './value-prompt/grade.ts';
import {model,renderView} from './value-prompt/presentation.ts';

const guide='参数格式为 pack 或 adapt 报告.json 材料.json [题号 1–6] [总上限] [预留] [cl100k_base 或 o200k_base]，或 verify 报告.json 材料.json [复核.html]。';
type Vocabulary='cl100k_base'|'o200k_base';
type Policy={question:number;limit:number;reserved:number;tokenizer:Vocabulary};
function policy({question,limit,reserved,tokenizer}:Policy){
  if(![question,limit,reserved].every(Number.isSafeInteger)||question<1||question>6||
    limit<1||limit>65536||reserved<0||reserved>limit||!['cl100k_base','o200k_base'].includes(tokenizer))
    throw new LocalError(guide);
  return {question,limit,reserved,tokenizer};
}
function parse([q='2',l='1024',r='192',v='cl100k_base']:string[]){
  if(![q,l,r].every(s=>/^(?:0|[1-9]\d{0,4})$/.test(s)))throw new LocalError(guide);
  return policy({question:+q,limit:+l,reserved:+r,tokenizer:v as Vocabulary});
}
function counter(v:Vocabulary){
  const enc=getEncoding(v);
  return (text:string)=>enc.encode(text,[],[]).length;
}
async function example(){
  const raw=JSON.parse(await readFile('data/mock-v1/files/examples/sample-02.json','utf8'));
  const input=acceptBusinessInput(raw),cl=counter('cl100k_base');
  const r=await diagnoseWithTools(input.diagnosisCase,createSnapshotReadTools(input,versionOf(raw)),
    {synthetic:input.synthetic,provenance:input.provenance,contextTokenCounter:cl});
  assert.equal(r.synthetic,true);
  const q=tape(r,1),choose=prepare(q,cl);
  return model(q,'cl100k_base',reserve,limits.map(n=>[n,choose(n,reserve)]),true);
}
export async function demonstration(){
  return renderView(await example());
}
function select(q:Tape,p:Policy,adaptive:boolean){
  if(q.screened)throw new LocalError('该报告未进入原因判断，不生成归因材料。');
  if(!q.facts.length)throw new LocalError('这两项没有可引用证据。请在原报告检查读取范围或换一组问题。');
  const count=counter(p.tokenizer);
  let selected;
  try{
    selected=adaptive?plan(q,count)(p.limit,p.reserved).cycle:prepare(q,count)(p.limit,p.reserved).joint.selected;
  }
  catch{throw new LocalError('材料超过本地复核上限，请缩短报告时间范围。')}
  if(!selected)throw new LocalError('剩余预算不足以保留一条完整证据，请增加上限或减少预留。');
  const {body,cost:tokens}=selected;
  const {ids,points}=inspect(q,body);
  assert.equal(tokens,count(body));assert.ok(tokens+p.reserved<=p.limit);
  return {comparison:{joint:{selected,blocked:false}},details:{tokens,rows:points.length,retained:ids.length,omitted:q.facts.length-ids.length,body}};
}
export async function main([mode,input,file,...args]:string[]){
  if(mode==='--check'||mode==='--demo'){
    if(input!==undefined)throw new LocalError(guide);
    const name='offline/value-review.html';
    const value=await example();
    assert.ok(await renderView(value)===await readFile(name,'utf8'));
    if(mode==='--demo'){
      const {joint,rows}=value.views[1024]!;
      if(!('cost' in joint)||!('cost' in rows))throw new LocalError('无法读取示例文件。');
      console.log('打开 '+name+'。比较访客和缺货时，整体择优正文 '+joint.cost+' Token，逐行表 '+
        rows.cost+' Token。切换至 768，核对缺货反证是否保留。');
    }
    console.log('示例 02 的双项数值材料已核对。');return;
  }
  const verify=mode==='verify';
  if((!verify&&mode!=='pack'&&mode!=='adapt')||!input||!file||args.length>(verify?1:4))throw new LocalError(guide);
  const saved=verify?await readLocal(file):undefined;
  if(verify&&(!saved||typeof saved!=='object'||Array.isArray(saved)))throw new LocalError('复核文件格式有误。');
  const p=verify?policy(saved):parse(args);
  const {report,reportDigest}=await verifiedReport(input,verify?{digest:saved.reportDigest}:undefined);
  if(report.observations.length>2048)throw new LocalError('报告超过 2048 条已读记录，请缩短报告时间范围。');
  const q=tape(report,p.question-1);
  const adaptive=verify?saved.format==='value-review-v2':mode==='adapt';
  const {comparison,details}=select(q,p,adaptive);
  const payload={format:adaptive?'value-review-v2':'value-review-v1',runId:report.runId,inputVersion:report.inputVersion,reportDigest,...p,...details};
  const packet={...payload,checksum:digestOf(payload)};
  if(verify){
    if(!isDeepStrictEqual(saved,packet))throw new LocalError('复核文件与从原报告重算的内容不一致。');
    if(args[0])await privateFile(args[0],await renderView(model(q,p.tokenizer,p.reserved,[[p.limit,comparison]],false)));
  }else await privateFile(file,JSON.stringify(packet,null,2)+'\n');
  console.log((verify?'已核对':'已生成')+'，保留 '+details.retained+' 条，略去 '+details.omitted+
    ' 条，引用 '+details.rows+' 行。正文 '+details.tokens+' Token，预留 '+p.reserved+'，上限 '+p.limit+
    '。材料含经营数据，仅供本地核对，请妥善保管。');
}
if(import.meta.main)main(process.argv.slice(2)).catch(error=>{
  console.error(error instanceof LocalError?error.message:'无法核对文件，请检查路径、UTF-8 编码、重复字段或报告完整性。');
  process.exitCode=1;
});
