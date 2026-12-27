import {once} from 'node:events';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {lstatSync,mkdirSync} from 'node:fs';
import {localTokenizer} from '../../src/experiments/replay.ts';
import {createDesk} from './server.ts';
import {Problem} from './model.ts';

export function portOf(s:string|undefined){
  if(s===undefined)return 4174;
  if(!/^\d{1,5}$/.test(s)||Number(s)>65535)throw new Problem(400,'INVALID_PORT');
  return Number(s);
}

export function storageFolder(project:string){
  const data=join(project,'data'),local=join(data,'local');
  try{
    if(!lstatSync(data).isDirectory())throw Error();
    try{mkdirSync(local,{mode:0o700})}
    catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
    if(!lstatSync(local).isDirectory())throw Error();
    return join(local,'followup');
  }catch{throw new Problem(503,'STORAGE_UNAVAILABLE')}
}

export async function launch(root:string,port:number){
  const server=createDesk(storageFolder(root),{contextTokenCounter:await localTokenizer()});
  try{
    server.listen(port,'127.0.0.1');await once(server,'listening');
    const address=server.address();
    if(!address||typeof address==='string')throw Error('LOCAL_ONLY');
    return {base:'http://127.0.0.1:'+address.port,shutdown:()=>server.shutdown()};
  }catch(e){await server.shutdown();throw e}
}

if(import.meta.main){
  try{
    const app=await launch(fileURLToPath(new URL('../../',import.meta.url)),portOf(process.env.PORT));
    console.log('跟进版已启动。请在同一端口运行诊断和登记。');
    console.log('数据与诊断　'+app.base+'/#workbench');
    console.log('跟进台账　　'+app.base+'/followup');
    console.log('仅确认登记的摘要和处理记录保存到 data/local/followup。原任务重启清空。');
    const stop=()=>{void app.shutdown().catch(()=>{process.exitCode=1})};
    process.once('SIGINT',stop);
    process.once('SIGTERM',stop);
  }catch(e){
    const code=(e as {code?:string}).code;
    const hints:Record<string,string>={
      EADDRINUSE:'端口已占用。可用 PORT=4175 npm run desk 在另一端口启动。',
      INVALID_PORT:'PORT 应为 0 至 65535 间的整数。',
      STORAGE_UNAVAILABLE:'请核实 data/local/followup 是受保护的本机目录，且数据库文件可读写。请先备份已有文件。',
      LEDGER_BUSY:'本机台账正被其他写入占用。请稍后再启动。'
    };
    console.error(hints[code??'']??'启动失败。请核对 Node.js 24、npm ci 和本机端口权限。');
    process.exitCode=1;
  }
}
