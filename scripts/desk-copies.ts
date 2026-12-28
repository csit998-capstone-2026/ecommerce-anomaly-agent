import {fileURLToPath} from 'node:url';
import {itemId} from './followup/model.ts';
import {CopyProblem,type Reason,makeCopy,verifyCopy,recoverCopy} from './desk-copies/files.ts';

export function request(args:string[]){
  if(args.length===1&&args[0]==='--backup')return {mode:'create' as const};
  const [flag,id]=args;
  if(args.length===2&&itemId(id)){
    if(flag==='--verify')return {mode:'verify' as const,id};
    if(flag==='--recover')return {mode:'recover' as const,id};
  }
  throw new CopyProblem('USAGE');
}
const help:Record<Reason,string>={
  USAGE:'请使用 npm run desk:backup 或 npm run desk:verify -- 副本编号 或 npm run desk:recover -- 副本编号。',
  NO_LEDGER:'当前工作区未找到台账。请核对目录，未新建台账。',
  NO_COPY:'未找到完整副本。请核对编号和完成清单。',
  PROTECTION:'请使用本机私有目录和普通文件。检查权限、所有者和链接。',
  INVALID_COPY:'记录、格式或清单校验未通过。请保留原件，选择其他可信副本。',
  BUSY:'台账暂忙。请保留现有记录，稍后再试。',
  STORAGE:'无法读取或写入。请检查磁盘挂载、剩余空间与权限。'
};
export async function invoke(root:string,args:string[]){
  try{
    const action=request(args);
    const x=action.mode==='create'?await makeCopy(root):action.mode==='verify'?
      await verifyCopy(root,action.id):await recoverCopy(root,action.id);
    const c=x.counts;
    const headline=action.mode==='recover'?'已核对独立恢复目录 data/local/recovery/'+x.id+'。原台账未替换。':
      (action.mode==='create'?'已创建副本 ':'副本核验通过 ')+x.id+'\n位置 data/local/copies/'+x.id;
    return {code:0,message:[headline,'完成时间 '+x.at+'（UTC）',
      c.items+' 项，已办结 '+c.closed+' 项，记录 '+c.events+' 条，回执 '+c.receipts+' 份，报告版本 '+c.versions+' 个。',
      '仅含已登记台账。请另存完整诊断报告。副本未加密，请离线妥善保管。'].join('\n')};
  }catch(e){
    const reason=e instanceof CopyProblem?e.code:'STORAGE';
    return {code:reason==='USAGE'?1:2,message:help[reason]};
  }
}
if(import.meta.main){
  const result=await invoke(fileURLToPath(new URL('../',import.meta.url)),process.argv.slice(2));
  if(result.code)console.error(result.message);else console.log(result.message);
  process.exitCode=result.code;
}
