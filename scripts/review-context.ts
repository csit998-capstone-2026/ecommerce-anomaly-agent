import {open,writeFile} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {rankCauses} from '../src/algorithms/ranking.ts';
import {validateBusinessDataset} from '../src/data/json-tools.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {parseUniqueJson} from '../src/runtime/input-format.ts';
import {sameSnapshot} from '../src/runtime/publication.ts';
import {digestOf} from '../src/runtime/requests.ts';
import {packetBook,readPacket,selectPacket,type Style} from './context-packet.ts';

const maximum=16*1024*1024;
const usage='参数格式：pack 报告.json 复核.json [512] [mixed|range|ordinal|raw] 或 verify 报告.json 复核.json [引用.json]';
class LocalError extends Error {}

async function read(path:string){
  const source=await open(path,'r');
  try{
    const info=await source.stat();
    if(!info.isFile()||info.size>maximum)throw new LocalError('请使用不超过 16 MiB 的本地 JSON 文件。');
    const bytes=Buffer.alloc(info.size+1);
    let filled=0;
    while(filled<bytes.length){
      const part=await source.read(bytes,filled,bytes.length-filled,null);
      if(!part.bytesRead)break;
      filled+=part.bytesRead;
    }
    if(filled!==info.size)throw new LocalError('读取期间文件发生变化，请重新选择。');
    const content=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,filled));
    return parseUniqueJson(content);
  }finally{await source.close()}
}

async function save(path:string,value:unknown){
  const json=JSON.stringify(value,null,2)+'\n';
  if(Buffer.byteLength(json)>maximum)throw new LocalError('输出文件超过 16 MiB，请减少正文预算。');
  try{await writeFile(path,json,{mode:0o600,flag:'wx'})}
  catch(error){
    if((error as NodeJS.ErrnoException).code==='EEXIST')throw new LocalError('目标文件已存在，请换用新文件名。');
    throw new LocalError('无法写入目标文件，请检查可用空间、目录和写入权限。');
  }
}

function checkPolicy(budget:unknown,style:unknown){
  if(typeof budget!=='number'||!Number.isSafeInteger(budget)||budget<1||budget>65536)
    throw new LocalError('正文预算必须是 1 到 65536 的整数。');
  if(typeof style!=='string'||!['mixed','range','ordinal','raw'].includes(style))throw new LocalError(usage);
  return {budget,style:style as Exclude<Style,'pointer'>};
}

async function main(args:string[]){
  const [mode,input,output,additional,encoding='mixed']=args;
  if(!input||!output||!(mode==='pack'&&args.length<=5||mode==='verify'&&args.length<=4))
    throw new LocalError(usage);
  if(mode==='pack'&&additional!==undefined&&!/^[1-9]\d{0,4}$/.test(additional))throw new LocalError(usage);
  const saved=mode==='verify'?await read(output):null;
  const {budget,style}=mode==='verify'?checkPolicy(saved?.budget,saved?.style):checkPolicy(Number(additional??512),encoding);
  const report=await read(input);
  if(typeof report?.runId!=='string'||!/^run-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(report.runId)||
      typeof report.inputVersion!=='string'||!/^[a-f0-9]{64}$/.test(report.inputVersion)||
      !Array.isArray(report.evidence)||report.evidence.length>32||!report.verification||!Array.isArray(report.ranking))
    throw new LocalError('请下载已完成任务的完整 JSON 报告。');
  const reportDigest=digestOf(report);
  if(mode==='verify'&&saved.reportDigest!==reportDigest)throw new LocalError('报告与复核文件的来源不符，请使用同一任务下载的原始报告。');
  const {diagnosisCase,observations,synthetic,provenance}=report;
  const dataset=validateBusinessDataset({diagnosisCase,observations,synthetic:synthetic??undefined,provenance});
  const count=await localTokenizer();
  // JSON omits optional fields whose in-memory value is undefined (e.g. temporalRole).
  // Compare the actual wire values before supplying the typed evidence to the publication check.
  const {evidence}=rankCauses(diagnosisCase,observations);
  if(!isDeepStrictEqual(JSON.parse(JSON.stringify(evidence)),report.evidence)||
      !sameSnapshot(dataset,{...report,evidence},report.tokenAccounting==='provided-counter'?count:undefined))
    throw new LocalError('无法从报告中的观测复算诊断，请检查文件及版本。');
  const book=packetBook(report);
  if(!book.facts.length)throw new LocalError('当前报告没有可引用证据，暂不生成正文。');
  const selected=selectPacket(book,style,[budget],count)[0];
  if(!selected)throw new LocalError('预算不足以保留一条完整证据，请提高正文预算。');
  const {tokens,body,items,exact}=selected;
  const packet={format:'evidence-review-v1',tokenizer:'cl100k_base',runId:report.runId,inputVersion:report.inputVersion,
    reportDigest,budget,style,tokens,facts:items,omitted:book.facts.length-items,exact,body};
  const references=readPacket(book,body);
  if(mode==='pack')await save(output,packet);
  else{
    if(!isDeepStrictEqual(saved,packet))throw new LocalError('正文、引用或统计信息与重新打包的结果不一致。');
    if(additional)await save(additional,{format:'evidence-references-v1',reportDigest,references});
  }
  console.log((mode==='pack'?'已生成':'已核对')+'，正文 '+tokens+' / '+budget+' Token，保留 '+items+
    ' 条，略去 '+packet.omitted+' 条。计数仅含 body 字符串。文件可能包含经营数据，请妥善保管。');
}
if(import.meta.main){
  main(process.argv.slice(2)).catch(error=>{
    // The report, local paths and parser diagnostics may contain business identifiers.
    console.error(error instanceof LocalError?error.message:'无法核对文件，请检查路径、UTF-8 编码、重复字段及报告是否完整。');
    process.exitCode=1;
  });
}
