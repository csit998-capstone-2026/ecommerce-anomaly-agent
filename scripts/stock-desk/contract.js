// The workbench receives an explicitly requested job response, never its
// private input. Validate scope and exact field order before reading a sheet.
const refusal=()=>Error('任务、报告或缺报清单已改变，请回到当前报告核对。');
const isMetric=k=>['price','promotion_active','units_sold','paid_orders','visitors','stock_on_hand'].includes(k);
export function sourcePath(scope){
  if(!/^run-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(scope?.id)||
    !/^[a-f0-9]{64}$/.test(scope.version))throw refusal();
  const path='/api/runs/'+scope.id;
  if(scope.href!==path+'/report')throw refusal();
  return path;
}
function binding(scope,fields){
  const path=sourcePath(scope);
  if(!Array.isArray(fields)||!fields.length||fields.length>60||
    !fields.every(x=>isMetric(x.metric)&&/^\d{4}-\d\d-\d\d$/.test(x.observedDate)))throw refusal();
  const pairs=fields.map(k=>k.observedDate+'|'+k.metric);
  if(new Set(pairs).size!==pairs.length)throw refusal();
  return JSON.stringify([path,scope.version,pairs]);
}
export async function deskCheck(api,m){
  const {scope,fields}=m,stamp=binding(scope,fields);
  if(!(m.job instanceof Blob)||!m.job.size||m.job.size>32*1048576)throw refusal();
  const record=api.parseUniqueJson(await api.fileText(m.job));
  if(!record||record.status!=='completed'||record.runId!==scope.id||
    record.inputVersion!==scope.version||record.outcome!==scope.outcome)throw refusal();
  if(record.successorRunId!==undefined&&record.successorRunId!==null)
    throw Error('这份报告已有后续复核。请检查复核状态并查看新版。');
  const r=api.reopen(JSON.stringify(record.report)),d=r.diagnosisCase;
  if(r.runId!==scope.id||r.inputVersion!==scope.version||r.outcome!==scope.outcome||
    d.storeId!==scope.store||d.skuId!==scope.sku||d.baselineWindow.start!==scope.before?.start||
    d.baselineWindow.end!==scope.before.end||d.anomalyWindow.start!==scope.after?.start||
    d.anomalyWindow.end!==scope.after.end)throw refusal();
  const plan=api.buildSupplementPlan(r,r.inputVersion);
  if(binding(scope,plan.slots)!==stamp||
     await api.browserVersion(plan)!==await api.browserVersion(record.supplementPlan))throw refusal();
  if(m.type==='verify')return {ok:true};
  if(m.type==='stock')return api.simulateStock(api,r);
  if(m.type!=='sheet')throw refusal();
  if(!(m.sheet instanceof Blob)||!m.sheet.size||m.sheet.size>1048576)throw Error('核实日报需为 1 MiB 以内的非空文件。');
  const result=api.reconcile(api,r,plan,await api.fileText(m.sheet),fields.map(()=>''));
  return {...result,stamp};
}

// Convert strictly to the native review format. It contains fixed template
// columns and validated numbers only. Reparse with the host's import rules.
export function filledChecklist(api,scope,fields,result){
  const stamp=binding(scope,fields);
  if(stamp!==result.stamp||result.count!==0||result.conflicts.length||
    !Array.isArray(result.selected)||!result.selected.length)throw refusal();
  const job={runId:scope.id,inputVersion:scope.version,supplementPlan:{slots:fields}};
  const rows=api.reviewSheet(job).split('\r\n'),expected={};
  let last=-1;
  if(rows.length!==fields.length+2)throw refusal();
  for(const {position:i,line,value} of result.selected){
    if(!Number.isSafeInteger(i)||i<=last||i>=fields.length||!Number.isSafeInteger(line)||line<2||
      typeof value!=='string'||value.length>128||!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value))throw refusal();
    const columns=rows[i+1].split(','),f=fields[i];
    if(columns.length!==7||columns[0]!==f.observedDate||columns[3]!==''||
      api.decimal(api,value,f.metric,line)!==value)throw refusal();
    expected[f.observedDate+'|'+f.metric]=String(Number(value));
    columns[3]=value;rows[i+1]=columns.join(',');last=i;
  }
  const csv=rows.join('\r\n');
  const parsed=api.planSheetFill(csv,job,{});
  if(parsed.same!==0||parsed.blanks!==fields.length-result.selected.length||
    JSON.stringify(parsed.fills)!==JSON.stringify(expected))throw refusal();
  return csv;
}

// The server usually reports a content length. Bound actual decoded bytes as
// they arrive even without a length and cancel the stream on the first excess.
export async function boundedRecord(res,limit=32*1048576){
  const reader=res.body?.getReader();
  if(!reader)throw refusal();
  const excessive=()=>Error('报告过大，请改用原有补查清单。');
  const encoded=res.headers.get('content-encoding');
  const length=(!encoded||encoded==='identity')&&res.headers.get('content-length');
  const chunks=[];
  let total=0,done=false;
  try{
    if(length&&Number(length)>limit)throw excessive();
    while(!done){
      const part=await reader.read();done=part.done;
      if(done)break;
      total+=part.value.byteLength;
      if(total>limit)throw excessive();
      if(part.value.byteLength)chunks.push(part.value);
    }
    if(!total)throw Error('报告内容为空，请检查连接。');
    if(length&&Number(length)!==total)throw Error('报告接收不完整，请重新核对。');
    return new Blob(chunks);
  }finally{
    if(!done)await reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}
