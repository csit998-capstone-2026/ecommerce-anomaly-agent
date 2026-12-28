const outdated=()=>Error('原件或预览已变化，请重新核对再确认。');
const exactFields=(v,fields)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fields.length&&
  fields.every(k=>Object.hasOwn(v,k));
const scope=v=>({runId:v.runId,inputVersion:v.inputVersion});
const bound=(a,b)=>a&&a.runId===b.runId&&a.inputVersion===b.inputVersion;
const ticketKeys=['turn','parentRunId','parentVersion','childVersion','intentVersion'];
const formKeys=['updated','fetched','source','values'];
const sameForm=(a,b)=>exactFields(a,formKeys)&&exactFields(b,formKeys)&&
  formKeys.every(k=>k==='values'?Array.isArray(a[k])&&a[k].length===b[k].length&&b[k].every((v,i)=>a[k][i]===v):a[k]===b[k]);

// Reject a mistyped count or a decimal silently rounded to a different source value.
function entry(metric,raw){
  if(typeof raw!=='string'||raw.length>128)throw Error('请逐项填写数字，尚未核实请留空。');
  const s=raw.trim();
  if(!s)return null;
  if(!/^\d+(?:\.\d+)?$/.test(s))throw Error('请用非负数字填写，金额用小数点，不要输入单位或分隔符。');
  const n=Number(s),[whole,frac='']=s.split('.');
  const expected=(whole.replace(/^0+(?=\d)/,'')+'.'+frac).replace(/0+$/,'').replace(/\.$/,'');
  let serialized=String(n);
  const tiny=/^(\d)(?:\.(\d+))?e-(\d+)$/.exec(serialized);
  if(tiny)serialized='0.'+'0'.repeat(Number(tiny[3])-1)+tiny[1]+(tiny[2]??'');
  if(n>Number.MAX_SAFE_INTEGER||serialized!==expected)throw Error('该数值过大或小数位过多，请核对原表。');
  if(metric==='promotion_active'&&n!==1&&n!==0)throw Error('促销标记只能为 1 或 0。');
  if(metric!=='price'&&!Number.isSafeInteger(n))throw Error('成交件数、访客数、订单数和库存都需要填写整数。');
  return n;
}
function localTime(iso){
  const v=new Date(iso);
  return new Date(v.getTime()-v.getTimezoneOffset()*60000).toISOString().slice(0,19).replace(/:00$/,'');
}
function example(plan){
  const d=plan.demo;
  if(!d)return;
  return {source:d.source,updated:localTime(d.sourceUpdatedAt),fetched:localTime(d.fetchedAt),
    values:plan.slots.map(x=>String(d.entries.find(e=>e.metric===x.metric&&e.observedDate===x.observedDate)?.value??''))};
}
export function changeFromForm(api,plan,f){
  if(!exactFields(f,formKeys)||!Array.isArray(f.values)||f.values.length!==plan.slots.length)throw outdated();
  if(typeof f.source!=='string'||!f.source.trim()||f.source.length>128||
    /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(f.source))
    throw Error('请提供有效的补查来源名称，最多 128 个字符。');
  const sourceUpdatedAt=api.localInputToIso(f.updated,'来源更新时间');
  const fetchedAt=api.localInputToIso(f.fetched,'获取时间');
  if(fetchedAt<sourceUpdatedAt)throw Error('获取时间不能早于来源更新时间。');
  const entries=[];
  for(const [n,{metric,observedDate}] of plan.slots.entries()){
    const value=entry(metric,f.values[n]);if(value===null)continue;
    if(sourceUpdatedAt.slice(0,10)<observedDate)throw Error('更新时间早于所选营业日，请核对实际更新时间和时区。');
    entries.push({metric,observedDate,value});
  }
  if(!entries.length)throw Error('请至少填写一项已核实的数值。');
  if(plan.demo&&sameForm(f,example(plan)))return structuredClone(plan.demo);
  return {source:f.source.trim(),sourceUpdatedAt,fetchedAt,entries};
}

async function snapshot(file,limit){
  if(!Number.isSafeInteger(file?.size)||file.size<=0||file.size>limit*1048576)
    throw Error('请重新选择完整的报告和当时的原始输入 JSON。');
  return new Blob([await file.arrayBuffer()]);
}

// A pending update owns a separate worker and can't replace the visible
// report. At publication we re-open the exact revised JSON and pair its input.
export function createUpdate(api,agent,progress=()=>{}){
  let parent,files,plan,summary,draft,job,receipt,readable,packet,result,turn=0,loaded=false,closed=false;
  const active=()=>{if(closed)throw outdated()};
  async function start(m){
    if(loaded)throw outdated();
    loaded=true;
    const saved=await snapshot(m.file,16),source=await snapshot(m.original,1);
    active();
    const reader=agent.createSession();
    try{
      const view=await reader.perform({type:'open',file:saved});
      if(!bound(view,m))throw outdated();
      await reader.perform({type:'match',...scope(m),file:source});
      const both=await Promise.all([saved.text(),source.text()]);
      const r=JSON.parse(both[0]);
      const p=api.buildSupplementPlan(r,r.inputVersion);
      if(r.revision&&!Number.isSafeInteger(r.revision.sequence+1))throw outdated();
      active();
      files=both;parent=view;plan=p;
      summary={...scope(r),outcome:view.outcome,lead:view.lead,later:view.later,remaining:p.total,
        missing:p.total,priorSequence:r.revision?.sequence??0,changeRatio:r.salesSummary.changeRatio};
      const {demo,...rest}=plan;
      return {...rest,example:example(plan)};
    }finally{reader.close()}
  }
  async function preview(m){
    draft=null;
    const current=++turn;
    const form=structuredClone(m.form);
    const change=changeFromForm(api,plan,form);
    const updates=api.changedSlots(plan,change);
    const source=JSON.parse(files[1]);
    let next;
    try{next=await api.applySupplement(source,plan,change)}
    catch(e){
      if(e?.status===413)throw Error('补查后的输入超过 1 MiB，请使用较短的时间段重新导入。');
      throw Error('无法补录，请核对营业日、输入单位、总量和来源时刻。');
    }
    const childVersion=await api.browserVersion(next);
    if(childVersion===parent.inputVersion)throw outdated();
    const intentVersion=await api.browserVersion(['supplement',parent.runId,parent.inputVersion,childVersion,change]);
    active();
    if(current!==turn||job)throw outdated();
    const ticket={turn:current,parentRunId:parent.runId,parentVersion:parent.inputVersion,childVersion,intentVersion};
    const revision={parentRunId:parent.runId,parentVersion:parent.inputVersion,sequence:summary.priorSequence+1,
      previous:{outcome:parent.outcome,changeRatio:summary.changeRatio,cause:parent.lead,missing:plan.total},changes:updates};
    draft={form,ticket,revision,raw:JSON.stringify(next)};
    return {ticket,changes:updates,change,observations:next.observations.length};
  }
  async function publish({ticket,revision,raw}){
    const work=agent.createSession(progress);
    const candidate=agent.createSession();
    try{
      active();
      const file=new Blob([raw]);
      const intake=await work.perform({type:'input',file});
      active();
      if(intake.inputVersion!==ticket.childVersion)throw outdated();
      const done=await work.perform({type:'start',inputVersion:ticket.childVersion});
      active();
      const data=JSON.parse(await work.perform({type:'export',...scope(done),which:'report'}));
      const json=JSON.stringify({...data,revision});
      const validated=await candidate.perform({type:'open',file:new Blob([json])});
      if(!bound(validated,done)||!validated.revision||done.inputVersion!==ticket.childVersion)throw outdated();
      await candidate.perform({type:'match',...scope(done),file});
      const remaining=api.buildSupplementPlan(data,data.inputVersion);
      active();
      receipt={...validated,phase:'diagnosed',duration:done.duration,delta:{
        previous:summary,changes:revision.changes,remaining:remaining.total,conflicts:remaining.conflictCount
      }};
      packet=raw;result=json;readable=candidate;
      return receipt;
    }finally{
      work.close();
      if(candidate!==readable)candidate.close();
    }
  }
  function confirm(m){
    if(!draft||!exactFields(m.ticket,ticketKeys)||!ticketKeys.every(k=>m.ticket[k]===draft.ticket[k])||
      !sameForm(m.form,draft.form))throw outdated();
    if(!job)job=publish(draft);
    return job;
  }
  async function perform(m){
    active();
    if(m.type==='prepare')return start(m);
    if(m.type==='confirm-update'&&bound(parent,m))return confirm(m);
    if(parent&&bound(parent,m)&&!job){
      if(m.type==='preview-update')return preview(m);
      if(m.type==='revoke'){draft=null;turn++;return true}
    }
    if(!bound(receipt,m))throw outdated();
    if(m.type==='export'){
      if(m.which==='input')return packet;
      if(m.which==='report')return result;
      if(m.which==='previous-report')return files[0];
      if(m.which==='previous-input')return files[1];
    }
    if(['question','evidence'].includes(m.type))return readable.perform(m);
    throw outdated();
  }
  return {async perform(m){const v=await perform(m);active();return structuredClone(v)},
    close(){closed=true;turn++;readable?.close();draft=files=plan=parent=receipt=packet=result=summary=job=null}};
}
