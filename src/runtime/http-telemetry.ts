import {randomUUID} from 'node:crypto';
import type {ServerResponse} from 'node:http';

type Operation='validate'|'submit'|'receipt'|'progress'|'revise'|'preview'|'cancel'|'export'|'diagnose'|
  'assistant'|'dataset'|'evaluation'|'other';
type Reason='interrupted'|'version'|'duplicate'|'busy'|'gone'|'access'|'timeout'|'state'|'input'|
  'service'|'internal'|'integrity'|'retention'|'sharing'|'unknown';
interface Issue {
  id:string;
  at:string;
  operation:Operation;
  reason:Reason;
  status:number|null;
  elapsedMs:number;
}
const windowSize=128;
const issueLimit=12;
const counts=()=>({total:0,active:0,responded:0,rejected:0,failed:0,disconnected:0});
type Counts=ReturnType<typeof counts>;
type Bucket={counts:Counts;durations:number[]};

// Only the response's lifetime links these values, never a route, header or payload.
const identities=new WeakMap<ServerResponse,{id:string;hint?:Reason}>();
function identity(response:ServerResponse){
  const existing=identities.get(response);
  if(existing)return existing;
  const value={id:randomUUID()};
  identities.set(response,value);
  return value;
}
export function requestId(response:ServerResponse){return identity(response).id}

export function recordIssue(response:ServerResponse,code:unknown){
  let hint:Reason|undefined;
  switch(code){
    case 'INPUT_CHANGED':case 'REVISION_CHANGED':case 'INPUT_REQUIRED':hint='version';break;
    case 'KEY_CONFLICT':case 'HAS_SUCCESSOR':hint='duplicate';break;
    case 'KEY_EXPIRED':case 'RUN_GONE':hint='gone';break;
    case 'KEY_CAPACITY':hint='retention';break;
    case 'SHARE_CAPACITY':hint='sharing';break;
    case 'CAPACITY':case 'UPLOAD_CAPACITY':hint='busy';break;
    case 'INCONSISTENT_REPORT':case 'PUBLIC_MISMATCH':hint='integrity';break;
    case 'DEADLINE':hint='timeout';break;
  }
  if(hint)identities.set(response,{id:requestId(response),hint});
}
function reason(status:number|null,hint?:Reason):Reason{
  if(status===null)return 'interrupted';
  if(hint)return hint;
  if(status===429)return 'busy';
  if(status===404||status===410)return 'gone';
  if(status===401||status===403)return 'access';
  if(status===408||status===504)return 'timeout';
  if(status===412||status===428)return 'version';
  if(status===409)return 'state';
  if(status===503)return 'service';
  if(status>=500)return 'internal';
  if(status>=400)return 'input';
  return 'unknown';
}
function operationFor(method:string|undefined,target:string|undefined):Operation|undefined{
  const path=target?.split(/[?#]/,1)[0];
  if(!path?.startsWith('/api/')||path==='/api/health'||path==='/api/operations')return;
  if(path==='/api/datasets/validate')return 'validate';
  if(path.startsWith('/api/datasets/'))return 'dataset';
  if(path==='/api/runs')return method==='POST'?'submit':'progress';
  if(path==='/api/runs/receipt')return 'receipt';
  if(path.startsWith('/api/runs/')){
    if(path.endsWith('/supplements/preview'))return 'preview';
    if(path.endsWith('/supplements'))return 'revise';
    if(path.endsWith('/cancel'))return 'cancel';
    if(path.endsWith('/report')||path.endsWith('/brief'))return 'export';
    return 'progress';
  }
  if(path==='/api/diagnose'||path==='/api/diagnose-dataset'||path==='/api/dashboard')return 'diagnose';
  if(path.startsWith('/api/assistant/'))return 'assistant';
  if(path.startsWith('/api/evaluations')||path==='/api/cases')return 'evaluation';
  return 'other';
}
function latency(durations:number[]){
  const sorted=durations.toSorted((a,b)=>a-b);
  const at=(p:number)=>sorted[Math.ceil(sorted.length*p)-1]??null;
  return {samples:sorted.length,p50:at(.5),p95:at(.95)};
}

export function createRequestMetrics(){
  const all=counts();
  const issues:Issue[]=[];
  const byOperation=new Map<Operation,Bucket>();
  function observe(response:ServerResponse,operation:Operation,row:Bucket){
    const id=requestId(response);
    const start=performance.now();
    for(const n of [row.counts,all]){n.total++;n.active++}
    let done=false;
    function settle(status:number|null){
      if(done)return;
      done=true;
      response.off('finish',finish);
      response.off('close',close);
      const elapsedMs=Math.max(0,Math.round(performance.now()-start));
      const outcome=status===null?'disconnected':status>=500?'failed':status>=400?'rejected':'responded';
      for(const n of [row.counts,all]){n.active--;n[outcome]++}
      if(status!==null){
        row.durations.push(elapsedMs);
        if(row.durations.length>windowSize)row.durations.shift();
      }
      if(outcome!=='responded'){
        issues.unshift({id,at:new Date().toISOString(),operation,status,elapsedMs,
          reason:reason(status,identities.get(response)?.hint)});
        if(issues.length>issueLimit)issues.pop();
      }
    }
    // Node's finish means handed off to the transport, not acknowledged by the browser.
    function finish(){settle(response.statusCode)}
    function close(){settle(null)}
    response.once('finish',finish);
    response.once('close',close);
    if(response.destroyed)close();
  }
  return {
    begin(response:ServerResponse,method:string|undefined,target:string|undefined){
      const operation=operationFor(method,target);
      if(!operation||typeof response.once!=='function')return;
      const row=byOperation.get(operation)??{counts:counts(),durations:[]};
      byOperation.set(operation,row);
      observe(response,operation,row);
    },
    snapshot(){
      const operations=Array.from(byOperation,([operation,row])=>({
        operation,counts:{...row.counts},latency:latency(row.durations),
      }));
      return {unit:'ms',window:windowSize,issueLimit,counts:{...all},operations,issues:issues.map(v=>({...v}))};
    },
  };
}
