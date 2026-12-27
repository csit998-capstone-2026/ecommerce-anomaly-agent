import {constants} from 'node:fs';
import {dirname,join} from 'node:path';
import {open,mkdtemp,writeFile,link,unlink,rmdir} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {rankCauses} from '../src/algorithms/ranking.ts';
import {validateBusinessDataset} from '../src/data/json-tools.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {parseUniqueJson} from '../src/runtime/input-format.ts';
import {sameSnapshot} from '../src/runtime/publication.ts';
import {digestOf} from '../src/runtime/requests.ts';

export const maximum=16*1024*1024;
export class LocalError extends Error {}

export async function readLocal(path:string,kind:'report'|'input'='report'){
  const input=kind==='input';
  const limit=input?1024*1024:maximum;
  const source=await open(path,constants.O_RDONLY|constants.O_NONBLOCK|(input?constants.O_NOFOLLOW:0));
  try{
    const info=await source.stat({bigint:true});
    if(!info.isFile()||info.size>limit)throw new LocalError('请使用不超过 '+(limit/1048576)+' MiB 的本地 JSON 文件。');
    const bytes=Buffer.alloc(Number(info.size)+1);
    let filled=0;
    while(filled<bytes.length){
      const part=await source.read(bytes,filled,bytes.length-filled,null);
      if(!part.bytesRead)break;
      filled+=part.bytesRead;
    }
    if(filled!==Number(info.size))throw new LocalError('读取期间文件发生变化，请重新选择。');
    const final=await source.stat({bigint:true});
    if(final.size!==info.size||final.mtimeNs!==info.mtimeNs||final.ctimeNs!==info.ctimeNs)
      throw new LocalError('读取期间文件发生变化，请重新选择。');
    const content=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,filled));
    return parseUniqueJson(content);
  }finally{await source.close()}
}

export async function verifiedReport(input:string,expected?:{digest:unknown}){
  const report=await readLocal(input);
  if(typeof report?.runId!=='string'||!/^run-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(report.runId)||
      typeof report.inputVersion!=='string'||!/^[a-f0-9]{64}$/.test(report.inputVersion)||
      !Array.isArray(report.evidence)||report.evidence.length>32||!report.verification||!Array.isArray(report.ranking))
    throw new LocalError('请下载已完成任务的完整 JSON 报告。');
  const reportDigest=digestOf(report);
  if(expected&&expected.digest!==reportDigest)throw new LocalError('报告与复核文件的来源不符，请使用同一任务下载的原始报告。');
  const {diagnosisCase,observations,synthetic,provenance}=report;
  const dataset=validateBusinessDataset({diagnosisCase,observations,synthetic:synthetic??undefined,provenance});
  const count=await localTokenizer();
  // JSON omits optional fields whose in-memory value is undefined (e.g. temporalRole).
  // Compare the actual wire values before supplying the typed evidence to the publication check.
  const {evidence}=rankCauses(diagnosisCase,observations);
  if(!isDeepStrictEqual(JSON.parse(JSON.stringify(evidence)),report.evidence)||
      !sameSnapshot(dataset,{...report,evidence},report.tokenAccounting==='provided-counter'?count:undefined))
    throw new LocalError('无法从报告中的观测复算诊断，请检查文件及版本。');
  return {report,reportDigest,count};
}

// A unique directory on the same filesystem keeps partial bytes private.
// link() publishes a fully closed file with create-only semantics, even across processes.
export async function privateFile(path:string,body:string){
  if(Buffer.byteLength(body)>maximum)throw new LocalError('输出文件超过 16 MiB，请减少正文预算。');
  let stage:string|undefined;
  try{
    stage=await mkdtemp(join(dirname(path),'.review-'));
    const tmp=join(stage,'payload');
    await writeFile(tmp,body,{mode:0o600,flag:'wx',flush:true});
    await link(tmp,path);
  }catch(error){
    if((error as NodeJS.ErrnoException).code==='EEXIST')throw new LocalError('目标文件已存在，请换用新文件名。');
    throw new LocalError('无法生成文件，请检查目录、剩余空间和硬链接支持。');
  }finally{
    if(stage){
      await unlink(join(stage,'payload')).catch(()=>{});
      await rmdir(stage).catch(()=>{});
    }
  }
}
