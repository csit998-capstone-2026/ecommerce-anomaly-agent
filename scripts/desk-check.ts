import {probe,readMessage} from './desk-check/probe.js';

export function checkPort(input?:string){
  if(input===undefined)return 4174;
  if(typeof input!=='string'||!/^[1-9]\d{0,4}$/.test(input)||Number(input)>65535)throw Error('Invalid port');
  return Number(input);
}
type Read=(path:string,init:RequestInit)=>Promise<Response>;
export async function inspect(port:number,get:Read=fetch){
  const origin='http://127.0.0.1:'+checkPort(String(port));
  const here:Read=(path,init)=>get(origin+path,init);
  const [d,w,l]=await Promise.all([probe('diagnosis',here),probe('work',here),probe('ledger',here)]);
  const state=d.state!=='ok'||w.state!=='ok'?'unavailable':l.state==='full'?'full':l.state==='ok'?'ok':'unavailable';
  return {port,state,diagnosis:d.state,work:w,ledger:l};
}
export function describe(report:Awaited<ReturnType<typeof inspect>>){
  const {port,diagnosis,work:w,ledger:l}=report;
  const rows=['检查本机端口 '+port+'　·　仅检查读取',
    diagnosis==='ok'?'诊断已连接。':'诊断连接未能核实，请确认启动命令和端口。',
    w.state==='ok'?'诊断任务　留存 '+w.retained+'，等待 '+w.queued+'，运行 '+w.running+'，清理 '+w.draining+
      '，直接读取 '+w.direct+'，接收中 '+w.receiving+'。':'任务状态尚未核实，请先保留当前窗口和回执。',
    readMessage(l)];
  if(['ok','full'].includes(l.state))rows.push('台账事项　'+l.items+' / '+l.max+'，已办结 '+l.closed+'，处理记录 '+l.events+
    '。本次进程暂忙 '+l.busy+' 次，存储异常 '+l.errors+' 次。');
  if(l.reopened||l.uncertain)rows.push('存储连接　重新连接 '+l.reopened+' 次，自动重读成功 '+l.retriedReads+
    ' 次，提交时中断 '+l.uncertain+' 次。次数为本次进程累计，单次保存以原回执为准。');
  rows.push('此检查没有写入台账。重启会清空内存任务，请先核对各窗口、下载报告并保留待确认的回执。');
  return rows.join('\n');
}
if(import.meta.main){
  const args=process.argv.slice(2);
  try{
    if(args.length>1||args.length&&args[0]!=='--json')throw Error();
    const result=await inspect(checkPort(process.env.PORT));
    console.log(args.length?JSON.stringify(result):describe(result));
    if(result.state!=='ok')process.exitCode=result.state==='full'?3:2;
  }catch{
    console.error('请使用 npm run doctor 或 npm run doctor -- --json。PORT 应为 1 到 65535 的十进制端口。');
    process.exitCode=1;
  }
}
