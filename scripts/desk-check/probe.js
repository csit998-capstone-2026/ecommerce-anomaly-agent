const count=n=>Number.isSafeInteger(n)&&n>=0;
const instant=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const invalid=()=>({state:'invalid'});

export function ledgerSnapshot(data){
  const {session:s,limits:l,totals:t}=data??{};
  if(l?.items!==500||l.revisions!==200||!instant(s?.since)||
    ![s.written,s.replayed,s.batches,s.batchReports,s.duplicates,s.conflicts,s.stale,s.busy,s.errors].every(count)||
    s.batches>s.written||s.batchReports<2*s.batches||s.batchReports>20*s.batches||
    ![t?.items,t?.closed,t?.events].every(count)||t.items>l.items||t.closed>t.items||
    t.events<t.items||t.events>t.items*l.revisions)return invalid();
  const connection=['reopened','retriedReads','uncertain'];
  const reports=connection.some(k=>Object.hasOwn(s,k));
  if(reports&&(!connection.every(k=>count(s[k]))||s.retriedReads>s.reopened||s.uncertain>s.errors))return invalid();
  return {state:t.items===l.items?'full':'ok',items:t.items,max:l.items,closed:t.closed,open:t.items-t.closed,
    events:t.events,busy:s.busy,errors:s.errors,...reports&&{reopened:s.reopened,retriedReads:s.retriedReads,uncertain:s.uncertain}};
}

export function operationSnapshot(value){
  const {capacity:c,ingress:i,direct:d}=value??{};
  if(!instant(value?.startedAt)||![c?.retained,c?.maxRecords,c?.queued,c?.running,c?.draining,c?.occupied,
    c?.maxConcurrent,i?.active,i?.limit,d?.active].every(count)||!c.maxRecords||c.retained>c.maxRecords||
    c.queued+c.running>c.retained||!c.maxConcurrent||c.occupied>c.maxConcurrent||
    c.occupied!==c.running+c.draining+d.active||!i.limit||i.active>i.limit)return invalid();
  return {state:'ok',retained:c.retained,queued:c.queued,running:c.running,draining:c.draining,direct:d.active,receiving:i.active};
}

// Keep diagnostics aggregate-only, even when another service is answering.
async function bounded(res,limit,signal){
  if(!/^application\/json(?:;|$)/i.test(res.headers.get('content-type')??'')||
      Number(res.headers.get('content-length'))>limit||!res.body){
    void res.body?.cancel().catch(()=>{});return;
  }
  const stream=res.body.getReader(),text=new TextDecoder('utf-8',{fatal:true});
  let size=0,content='';
  const cancel=()=>{void stream.cancel().catch(()=>{})};
  signal.addEventListener('abort',cancel,{once:true});
  try{
    for(;;){
      signal.throwIfAborted();
      const {value,done}=await stream.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit){cancel();return}
      content+=text.decode(value,{stream:true});
    }
    return JSON.parse(content+text.decode());
  }catch{cancel();return}
  finally{signal.removeEventListener('abort',cancel);stream.releaseLock()}
}
const paths={ledger:'/api/followup/stats',work:'/api/operations',diagnosis:'/api/health'};
export async function probe(name,get=fetch,parent,timeout=4000){
  if(!Object.hasOwn(paths,name))throw Error('Unknown check');
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeout);
  const signal=parent?AbortSignal.any([controller.signal,parent]):controller.signal;
  const stopped=()=>({state:parent?.aborted?'cancelled':'timeout'});
  const headers=name==='ledger'?{'X-Followup':'1'}:{};
  try{
    signal.throwIfAborted();
    const reply=await get(paths[name],{method:'GET',headers,cache:'no-store',redirect:'error',signal});
    const data=await bounded(reply,name==='work'?196608:16384,signal);
    if(signal.aborted)return stopped();
    if(reply.status===404)return {state:'missing'};
    if(reply.status===503&&name==='ledger'){
      if(data?.code==='STORAGE_UNAVAILABLE')return {state:'storage'};
      if(data?.code==='LEDGER_CHANGED')return {state:'changed'};
      if(data?.code==='LEDGER_BUSY')return {state:'busy'};
    }
    if(reply.status!==200)return {state:'unavailable'};
    if(name==='ledger')return ledgerSnapshot(data);
    if(name==='work')return operationSnapshot(data);
    return data?.status==='ok'&&data?.mode==='read-only-diagnosis'?{state:'ok'}:invalid();
  }catch{return signal.aborted?stopped():{state:'offline'}}
  finally{clearTimeout(timer)}
}
export const probeLedger=(get=fetch,parent,timeout)=>probe('ledger',get,parent,timeout);

export function makeWatcher(read,present,now=Date.now){
  let active,last;
  function pause(){
    const previous=active;
    active=undefined;
    if(previous){last=undefined;previous.token.abort()}
  }
  function run(force=false){
    if(active)return active.promise;
    const start=now();
    if(!force&&last!==undefined&&start>=last&&start-last<30000)return Promise.resolve();
    const token=new AbortController(),job={token};
    active=job;
    job.promise=(async()=>{
      let value;
      try{value=await read(token.signal)}
      catch{value={state:'offline'}}
      if(active!==job||token.signal.aborted)return;
      active=undefined;last=now();present(value,last);
    })();
    return job.promise;
  }
  return {run,pause};
}

export function readMessage(result){
  switch(result.state){
    case 'ok':return '台账可读 · 未办结 '+result.open+' 项';
    case 'full':return '台账已达上限，仍可查看和处理原有事项。';
    case 'changed':return '原台账的文件、权限或记录已变化。请核实原数据盘和文件，勿用空文件替换。';
    case 'busy':return '台账暂忙，稍后再核对。';
    case 'storage':return '台账暂时无法读取，请检查本机数据盘是否连接、剩余空间和目录权限。';
    case 'missing':return '未找到台账接口，请确认打开了跟进版和正确的端口。';
    case 'invalid':return '台账统计无法核实，请核对服务版本。';
    case 'timeout':return '台账读取超时，请稍后重新核对。';
    case 'offline':return '台账未连接，请核对本地服务。';
    default:return '本次未能核对台账，请稍后再试。';
  }
}
