import {LocalError,privateFile,readLocal,verifiedReport} from './local-report-file.ts';
import {isDeepStrictEqual} from 'node:util';
import {packetBook,readPacket,selectPacket,type Style} from './context-packet.ts';

const usage='参数格式：pack 报告.json 复核.json [512] [mixed|range|ordinal|raw] 或 verify 报告.json 复核.json [引用.json]';
const save=(path:string,value:unknown)=>privateFile(path,JSON.stringify(value,null,2)+'\n');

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
  const saved=mode==='verify'?await readLocal(output):null;
  const {budget,style}=mode==='verify'?checkPolicy(saved?.budget,saved?.style):checkPolicy(Number(additional??512),encoding);
  const {report,reportDigest,count}=await verifiedReport(input,
    mode==='verify'?{digest:saved.reportDigest}:undefined);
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
