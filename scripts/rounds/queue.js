import {reviewWeek} from './week.js';

export function roundRequest(send){
  return async (path,options={},timeout=12000,note=()=>{})=>{
    const get=typeof path==='string'&&/^\/api\/runs\/run-[a-f\d-]{36}$/.test(path);
    if(get?(options.method??'GET')!=='GET':!['/api/datasets/validate','/api/runs','/api/runs/receipt'].includes(path)||
        options.method!=='POST')throw Error('未知的巡检请求。');
    const response=await send(path,{...options,signal:AbortSignal.timeout(timeout),cache:'no-store',redirect:'error'});
    const requestId=response.headers.get('x-request-id');
    note(requestId);
    const body=await response.json();
    if(!response.ok){
      throw Object.assign(Error('本机服务未能处理这项请求。'),{status:response.status,requestId,code:body?.code,
        retryAfter:Number(response.headers.get('retry-after'))});
    }
    if(response.status!==(path==='/api/runs'?202:200))throw Error('响应状态不一致。');
    return body;
  };
}

function checkRoundTask(task,data,entry,api){
  const source=task?.sourceDeclaration,d=data.diagnosisCase;
  if(!api.runtime.matchesTask(entry.id,task,entry.version)||task.parentRunId||
     !api.receipts.progressed(entry.last,task.status)||source?.synthetic!==(data.synthetic??null)||
     source?.provenance!==data.provenance||source?.authenticated!==false||
     !['skuId','storeId','caseId'].every(k=>task[k]===d[k]))throw Error('任务不一致');
  if(task.status!=='completed')return;
  const r=task.report,s=r.salesSummary;
  const expected={id:entry.id,version:entry.version,store:d.storeId,sku:d.skuId,
    before:d.baselineWindow,after:d.anomalyWindow,outcome:task.outcome};
  api.inspectReport(r,api.reviewDirection,expected);
  if(s.gap!==null||s.baselineDays!==7||s.anomalyDays!==7||
     s.baselineDailyAverage!==entry.before/7||s.anomalyDailyAverage!==entry.after/7||
     !Number.isFinite(s.changeRatio)||Math.abs(s.changeRatio+entry.delta/entry.before)>1e-12||
     typeof r.recommendation!=='string'||!r.recommendation.trim())throw Error('报告不一致');
  // The validated CSV has exactly one observation per day and metric.
  const original=new Map(data.observations.filter(o=>r.queriedMetrics.includes(o.metric)).map(o=>[o.observationId,o]));
  for(const o of r.observations){
    const item=original.get(o.observationId);
    if(!item||Object.keys(item).length!==Object.keys(o).length||
       Object.keys(item).some(k=>item[k]!==o[k]))throw Error('记录不一致');
    original.delete(o.observationId);
  }
  if(original.size)throw Error('缺少记录');
}

// Private entries own immutable JSON, acknowledgement keys and last trusted
// server state. Rendering only sees a projection. No retry can change an ID.
export function createRoundQueue(input,api,notify=()=>{}){
  const {receipts,runtime,intake}=api;
  const wait=api.wait??(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
  if(!Array.isArray(input)||input.length<1||input.length>5||
      new Set(input.map(r=>r.skuId)).size!==input.length||
      input.some(r=>!['ready','blocked'].includes(r.phase)))throw Error('请重新选择商品。');
  const entries=structuredClone(input);
  const eligible=entries.filter(r=>r.phase==='ready');
  if(new Set(eligible.map(e=>e.storeId)).size>1||new Set(eligible.map(e=>e.version)).size!==eligible.length||
     eligible.some(e=>!Array.isArray(e.gaps)||typeof e.body!=='string'||!/^[a-f\d]{64}$/.test(e.version)))throw Error('预检版本无效。');
  const sleepers=[];
  let started=false,paused=false,active=0;
  function view(){
    const rows=entries.map(({skuId,storeId,phase,version,pairs,reason,id,before,after,delta,gaps,reads,reuse,request,recovered,recommendation,outcome})=>
      ({skuId,storeId,phase,version,pairs:pairs&&structuredClone(pairs),reason,id,before,after,delta,gaps:gaps?.slice(),reads,reuse,request,recovered,recommendation,outcome}));
    const count=(...values)=>rows.filter(r=>values.includes(r.phase)).length;
    return {rows,started,paused,active,ready:count('ready'),blocked:count('blocked'),queued:count('queued'),
      done:count('completed'),failed:count('cancelled','failed'),unknown:count('unknown','unconfirmed'),
      refused:count('refused','busy'),shared:rows.filter(r=>r.reuse).length,recovered:rows.filter(r=>r.recovered).length,
      reads:rows.reduce((n,r)=>n+(r.reads??0),0)};
  }
  const changed=()=>notify(view());
  async function follow(e,data,request,initial){
    for(let i=0;i<16;i++){
      const run=i===0&&initial?initial:await request('/api/runs/'+e.id,{},6500);
      checkRoundTask(run,data,e,api);
      e.last=run.status;
      if(run.status==='completed'){
        e.reads=run.progress.reads;e.phase=run.status;e.recommendation=run.report.recommendation;
        e.outcome=run.outcome;e.completed=structuredClone(run);return;
      }
      if(['failed','cancelled'].includes(run.status)){
        e.phase=run.status;
        e.reason=run.status==='failed'?'任务执行失败，请从近期任务核对。':'任务已取消。';return;
      }
      if(i<15)await wait(Math.min(1500,150*(i+1)));
    }
    throw Error('尚未完成');
  }
  // Keep the short local digest step in selection order. Release the next
  // admission as soon as the request is sent, never after the HTTP response.
  let admission=Promise.resolve();
  async function processEntry(e,action){
    const ahead=admission;
    let release;
    admission=new Promise(resolve=>{release=resolve});
    const request=(path,opt,ms)=>api.request(path,opt,ms,ref=>{
      if(runtime.requestReference({requestId:ref}))e.request=ref.slice(0,8);
    });
    const {version}=e;
    let claim;
    try{
      await ahead;
      let data,d;
      try{
        data=JSON.parse(e.body);d=data.diagnosisCase;
        if(!d||d.skuId!==e.skuId||d.storeId!==e.storeId||await intake.browserVersion(data)!==version){
          e.phase='blocked';e.reason='预检后数据变动，请重新选择。';return;
        }
        e.pairs=reviewWeek(data.observations);
      }finally{release()}
      if(action==='task'){await follow(e,data,request);return}
      if(action==='send'){
        claim=receipts.claimRequest(version);
        if(!claim.key){
          e.phase='busy';e.reason=claim.mode==='full'?receipts.pendingLimit:receipts.alreadyChecking;return;
        }
        e.key=claim.key;
      }
      if(action==='lookup'||claim?.mode==='recover'){
        const task=await receipts.lookupReminder(request,version,e.key,version);
        const candidate={...e,id:task.runId,last:task.status};
        checkRoundTask(task,data,candidate,api);
        e.id=task.runId;e.last=task.status;e.recovered=true;
        receipts.closeRequest(version,e.key);
        e.phase='following';changed();await follow(e,data,request,task);return;
      }
      let accepted;
      try{
        accepted=await request('/api/runs',{method:'POST',headers:{'Content-Type':'application/json',
          'Idempotency-Key':e.key,'X-Input-Version':version,'X-Run-Policy':'reuse'},body:e.body});
      }catch(error){
        const reason=receipts.capacityRefusal(error,version,e.key);
        if(reason&&runtime.requestReference(error)&&
           ['CAPACITY','KEY_CAPACITY','SHARE_CAPACITY','UPLOAD_CAPACITY'].includes(error.code)){
          e.phase='refused';e.reason='本次明确未创建任务。请稍后单独再试。';delete e.key;return;
        }
        throw error;
      }
      if(!runtime.matchesAdmission(accepted,d,version,'reuse'))throw Error('受理内容不一致');
      e.id=accepted.runId;e.last=accepted.status;e.reuse=accepted.reuse;
      receipts.closeRequest(version,e.key);
      e.phase='following';changed();await follow(e,data,request);
    }catch(error){
      if(e.id){
        e.phase='unconfirmed';
        e.reason=error?.status===404?'原任务暂不可见，可能已清理。请查看保存的报告。':'已受理，暂未核对到一致的结果。';
      }else if(e.key){
        e.phase='unknown';e.reason='尚未确认提交。核对只查原回执，不重复上传。';
      }else{
        e.phase='blocked';e.reason='不能确认本次输入，请返回重新预检。';
      }
    }finally{
      if(claim?.key)receipts.releaseRequest(version,claim.key);
    }
  }
  function dispatch(e,action){
    e.phase=action==='send'?'sending':'following';e.reason='';active++;
    void processEntry(e,action).finally(()=>{
      active--;
      pump();
    });
  }
  function pump(){
    while(started&&!paused&&active<2){
      const item=entries.find(e=>e.phase==='queued');
      if(!item)break;
      dispatch(item,'send');
    }
    changed();
    if(!active)for(const resolve of sleepers.splice(0))resolve();
  }
  function start(confirmed=false){
    if(started||!eligible.length||confirmed!==true&&eligible.some(r=>r.gaps.length))return false;
    started=true;
    for(const r of eligible)r.phase='queued';
    pump();return true;
  }
  function pause(){
    if(!started||paused||!entries.some(e=>e.phase==='queued'))return false;
    paused=true;changed();return true;
  }
  function resume(){
    if(!paused)return false;
    paused=false;pump();return true;
  }
  function retry(index){
    const row=Number.isInteger(index)&&entries[index];
    if(!started||paused||!row||active>=2||!['refused','busy','unknown','unconfirmed'].includes(row.phase))return false;
    dispatch(row,row.phase==='unknown'?'lookup':row.phase==='unconfirmed'?'task':'send');
    changed();return true;
  }
  const idle=()=>active===0?Promise.resolve():new Promise(resolve=>sleepers.push(resolve));
  function matches(id,task){
    const row=entries.find(e=>e.id===id&&e.phase==='completed');
    if(!row||!task||task.status!=='completed')return false;
    try{
      checkRoundTask(task,JSON.parse(row.body),row,api);
      return runtime.samePublication(row.completed,task);
    }catch{return false}
  }
  // Capture a single instant. Never serialize queue entries or pending keys.
  function snapshot(){
    const rows=entries.filter(r=>r.phase==='completed').map(r=>({
      gaps:r.gaps.slice(),report:structuredClone(r.completed.report)
    }));
    return rows.length?{selected:entries.length,rows}:null;
  }
  return {view,start,pause,resume,retry,idle,matches,snapshot};
}
