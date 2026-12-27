import {reviewSheet,planSheetFill,revisionCopy} from './review-sheet.js';
import { requestKey, closeRequest, releaseRequest, capacityRefusal, pendingLimit } from './receipts.js';
import { publicSnapshot, requestReference } from './runtime-ui.js';
import { outcomeLabels } from './business-view.js';
import { browserVersion, localInputToIso, timeExplanation } from './intake.js';

const units={units_sold:'件',paid_orders:'单',visitors:'人',stock_on_hand:'件',price:'元',promotion_active:'0 否 / 1 是'};
const reasons={absent:'未提供',missing:'缺失',stale:'过期',error:'读取失败'};
const version=/^[0-9a-f]{64}$/;
const runId=/^run-[a-f0-9-]{36}$/;
const dateTime=value=>{
  const t=new Date(value);
  return new Date(t.getTime()-t.getTimezoneOffset()*60000).toISOString().slice(0,16);
};
function node(parent,tag,text,attributes={}){
  const el=document.createElement(tag);
  if(text!==null)el.textContent=text;
  for(const [k,v] of Object.entries(attributes))el.setAttribute(k,v);
  parent.append(el);
  return el;
}
function button(parent,id,text,action,primary=false){
  const b=node(parent,'button',text,{type:'button',id,class:primary?'primary-button':'secondary-button'});
  b.addEventListener('click',action);
  return b;
}
function errorMessage(error,published){
  if(error.code==='HAS_SUCCESSOR')return '当前报告已提交过复核。请刷新任务状态，查看已提交的版本。';
  if(error.status===404||error.status===410)return '任务已不在本机记录中。请用原始文件重新诊断。';
  if(error.status===409||error.status===412)return '数据版本已变化，请刷新任务后再核对。';
  if(error.status===413)return '补查后数据超过 1 MiB，请缩短日期范围后重新导入。';
  if(error.status===422)return '请核对填入的数值和更新时间，确保同一记录只补充一次。';
  if(error.status===429)return '本机正在处理其他请求，稍后可以直接重试。';
  return published?'尚未收到复核回执。可以重试确认，系统会识别同一次提交。':'未能载入预览，请稍后重试。';
}

export function createReviewDrafts(changed=()=>{}){
  const items=new Map();
  const id=run=>JSON.stringify([run.runId,run.inputVersion]);
  return {
    save(run,value){
      const key=id(run),old=items.delete(key);
      items.set(key,structuredClone(value));
      if(items.size>20)items.delete(items.keys().next().value);
      if(!old)changed();
    },
    get:run=>structuredClone(items.get(id(run))),
    has:run=>items.has(id(run)),
    forget(run){if(items.delete(id(run)))changed()},
  };
}

export function linkReviewSlot(host,calendar,run,metrics){
  if(run.successorRunId||calendar.hidden)return;
  const slot=run.supplementPlan?.slots.find(s=>s.priority==='onset'&&s.observedDate===run.report.verification.timingGap?.day);
  const holder=calendar.querySelector('li');
  const form=host.querySelector('#supplement-form');
  if(!holder||!slot||!form)return;
  const input=[...form.querySelectorAll('input[data-day]')].find(el=>
    el.dataset.day===slot.observedDate&&el.dataset.metric===slot.metric);
  if(!input)return;
  const find=button(holder,'check-onset','核对当天'+metrics[slot.metric],()=>{
    if(!form.isConnected||!input.isConnected||input.disabled||!find.isConnected)return;
    form.open=true;
    input.focus({preventScroll:true});
    input.scrollIntoView({behavior:'instant',block:'center'});
  });
  find.setAttribute('aria-controls',form.id);
}

export function createReviewPanel(host,{request,metrics,open,refresh,draftsChanged,readFile,originalText,parseOriginal}){
  const drafts=createReviewDrafts(draftsChanged);
  let active=null;
  function render(run){
    if(run&&active?.id===run.runId&&active.next===run.successorRunId)return;
    host.replaceChildren();
    host.hidden=true;
    active=null;
    if(!run||run.status!=='completed')return;
    const plan=run.supplementPlan;
    const revision=run.report?.revision;
    const state={id:run.runId,next:run.successorRunId};
    active=state;
    const live=()=>active===state;
    if(revision){
      const row=node(host,'div',null,{id:'revision-summary',class:'version-change'});
      const info=node(row,'div',null);
      node(info,'strong','补查复核 '+revision.sequence+' · '+outcomeLabels[revision.previous.outcome]+' → '+outcomeLabels[run.outcome]);
      const dates=revision.changes.slice(0,3).map(r=>r.observedDate+' '+metrics[r.metric]);
      node(info,'p','本次补充 '+revision.changes.length+' 条记录（'+dates.join('、')+(revision.changes.length>3?' 等':'')+
        '）。数据由操作者提供，来源未经核验。');
      button(row,'revision-parent','查看上版',()=>open(revision.parentRunId,revision.parentVersion));
    }
    const check=run.report?.completion;
    if(check){
      const area=node(host,'section',null,{id:'missing-sales','aria-labelledby':'missing-sales-title'});
      const text=node(area,'div',null);
      node(text,'strong',check.title,{id:'missing-sales-title'});
      node(text,'p',check.detail);
      node(text,'small',check.scope);
      const visit=!run.successorRunId&&check.next&&plan?.slots.some(s=>
        s.metric==='units_sold'&&s.observedDate===check.next);
      if(visit){
        const action=button(area,'check-sales-day','先核对 '+check.next,()=>{
          if(!live())return;
          const panel=host.querySelector('#supplement-form');
          const field=[...host.querySelectorAll('input[data-metric="units_sold"]')].find(el=>el.dataset.day===check.next);
          if(panel&&field){
            panel.open=true;
            field.focus({preventScroll:true});
            field.scrollIntoView({behavior:'instant',block:'center'});
          }
        });
        action.setAttribute('aria-controls','supplement-form');
      }else if(!run.successorRunId)node(text,'p',check.action);
    }
    if(run.successorRunId){
      drafts.forget(run);
      const row=node(host,'div',null,{class:'version-change'});
      node(row,'span','这份报告已有后续复核，原始结论保留在此。');
      button(row,'revision-next','查看后续复核',()=>open(run.successorRunId));
    }else if(plan){
      if(plan.conflictCount){
        node(host,'p','发现 '+plan.conflictCount+' 处来源冲突。请在原表核对 '+
          plan.conflicts.map(r=>r.observedDate+' '+metrics[r.metric]).join('、')+' 后重新导入。此处不能覆盖有效记录。');
      }
      if(plan.bulkRequired)node(host,'p','单期超过 366 天，请整理完整报表后再导入。');
      else if(plan.slots.length)formFor(run,plan,live);
    }
    host.hidden=!host.childElementCount;
  }
  function formFor(run,plan,live){
    const details=node(host,'details',null,{id:'supplement-form'});
    const first=plan.slots[0];
    const isPublic=publicSnapshot(run);
    node(details,'summary',isPublic?'只有销售记录，如何补充其他证据？':'补充'+(first.priority==='onset'?'起跌日':'')+metrics[first.metric]+
      (plan.total>1?'等 '+plan.total+' 处记录':'记录')+'，复核结论');
    const form=node(details,'form',null,{autocomplete:'off'});
    if(isPublic)node(form,'p','若能取得相同时期的库存或访客数据，可导入完整报表。无其他来源时请留空，不能用零代替未知数据。');
    node(form,'p','只填写已核对的数据。空白表示暂不补充，0 表示确实为零。新报告保留与上版的对照，原文件不变。');
    if(plan.total>plan.slots.length)node(form,'p','本次先列出 '+plan.slots.length+' 处。提交后可在新报告继续补查，或一次导入完整文件。');
    const demo=plan.demo?button(form,'fill-demo','填入合成示例，体验复核',()=>fill(plan.demo)):null;
    const batch=node(form,'section',null,{class:'review-sheet','aria-label':'批量补查'});
    const controls=node(batch,'div',null);
    const download=button(controls,'review-template','下载待核对清单',saveSheet);
    const choose=button(controls,'review-import','从清单填入草稿',()=>upload.click());
    const upload=node(controls,'input',null,{type:'file',hidden:'',id:'review-upload',accept:'.csv','aria-label':'选择本报告的补查清单'});
    const revert=button(controls,'review-revert','撤销本次填入',revertSheet);
    revert.hidden=true;
    const instructions=node(batch,'p','只填“核对值”列，保存为 UTF-8 CSV。仅限本机当前报告，重启前请另存原始输入。',{id:'review-sheet-help'});
    choose.setAttribute('aria-describedby',instructions.id);
    const feedback=node(batch,'p','',{id:'review-sheet-feedback',role:'status'});
    const fields=node(form,'div',null,{class:'review-entries'});
    const values=plan.slots.map(slot=>{
      const label=node(fields,'label',null);
      node(label,'strong',slot.observedDate+' · '+metrics[slot.metric]+'（'+units[slot.metric]+'）');
      node(label,'span',(slot.priority==='onset'?'起跌日':slot.window==='anomaly'?'观察期':'对照期')+' · '+reasons[slot.reason]);
      const input=node(label,'input',null,{type:'number',inputmode:slot.metric==='price'?'decimal':'numeric',min:0,
        max:slot.metric==='promotion_active'?1:Number.MAX_SAFE_INTEGER,step:slot.metric==='price'?'any':'1',
        placeholder:'未补充','data-metric':slot.metric,'data-day':slot.observedDate});
      return {slot,input};
    });
    const sourceData=node(form,'div',null,{class:'review-origin'});
    function field(id,name,type,extra={}){
      const label=node(sourceData,'label',name);
      return node(label,'input',null,{id,type,required:'',...extra});
    }
    const source=field('supplement-source','本批数据来源','text',{maxlength:128,placeholder:'例如 店铺价格日报'});
    const updated=field('supplement-updated','原表更新时间','datetime-local');
    const fetched=field('supplement-fetched','获取时间','datetime-local');
    const help=node(form,'p','',{id:'supplement-time'});
    updated.setAttribute('aria-describedby',help.id);
    fetched.setAttribute('aria-describedby',help.id);
    const tools=node(form,'div',null,{class:'draft-controls'});
    const notice=node(tools,'p','',{id:'revision-draft',role:'status'});
    const clear=button(tools,'revision-clear','清空草稿',()=>reset(false));
    const undo=button(tools,'revision-undo','撤销清空',()=>reset(true));
    const preview=node(form,'button','预览变更',{id:'revision-preview',type:'submit',class:'secondary-button'});
    const message=node(form,'p','',{id:'revision-feedback',role:'status'});
    const proposal=node(form,'div',null,{id:'revision-proposal',hidden:''});
    const summary=node(proposal,'div',null);
    const confirm=button(proposal,'revision-confirm','确认并重新诊断',publish,true);
    const copyArea=node(proposal,'section',null,{class:'revision-archive'});
    const copyButton=button(copyArea,'revision-copy','另存补查后的输入',()=>{
      if(!live()||submitting||!draft||copyButton.disabled)return;
      if(originalText(run.inputVersion))void saveCopy();
      else localFile.click();
    });
    const localFile=node(copyArea,'input',null,{type:'file',id:'revision-original',hidden:'',accept:'.json,application/json'});
    const helpCopy=node(copyArea,'small','本地副本含原表全部指标和本次补查，请妥善保管。下载不会提交。',{id:'revision-copy-help'});
    const copyNote=node(copyArea,'p',null,{role:'status',id:'revision-copy-note'});
    copyButton.setAttribute('aria-describedby',helpCopy.id+' '+copyNote.id);
    let epoch=0,draft=null,submitting=false,copyTicket=0;
    function describeCopy(){
      const here=!!originalText(run.inputVersion);
      copyButton.textContent=here?'另存补查后的输入':'选择原版 JSON 并另存';
      copyButton.disabled=false;
      copyNote.dataset.state='';
      copyNote.textContent=here?'':'请提供版本 '+run.inputVersion.slice(0,12)+' 的完整原版输入，仅在本机核对。';
    }
    localFile.addEventListener('change',()=>{
      const file=localFile.files[0];
      localFile.value='';
      if(file)void saveCopy(file);
    });
    async function saveCopy(file){
      if(!draft||!live()||submitting)return;
      const current=draft,ticket=++copyTicket;
      const valid=()=>live()&&!submitting&&draft===current&&ticket===copyTicket;
      copyButton.disabled=true;
      copyNote.dataset.state='';
      copyNote.textContent='正在本机核对原版和补查后的输入版本…';
      try{
        if(file&&(!/\.json$/i.test(file.name)||file.size>1024*1024))throw Error('请选择 1 MiB 以内的原版 JSON。');
        const text=file?await readFile(file):originalText(run.inputVersion);
        if(!valid())return;
        const revised=await revisionCopy(parseOriginal(text),current);
        if(!valid())return;
        if(JSON.stringify(read())!==current.body||(!file&&originalText(run.inputVersion)!==text))throw Error('输入已变化，请重新预览。');
        const blob=new Blob([JSON.stringify(revised)],{type:'application/json;charset=utf-8'});
        if(blob.size>1024*1024)throw Error('副本超过 1 MiB，请缩短日期范围后重新导入。');
        const address=URL.createObjectURL(blob);
        try{
          const link=document.createElement('a');
          link.href=address;
          link.download='diagnosis-revised-'+current.inputVersion.slice(0,12)+'.json';
          link.click();
        }finally{setTimeout(()=>URL.revokeObjectURL(address),1200)}
        copyNote.textContent='已生成版本 '+current.inputVersion.slice(0,12)+' 的预览副本。仍需确认才会重新诊断。';
      }catch(error){
        if(valid()){
          copyNote.dataset.state='error';
          copyNote.textContent=(error.message||'无法核对输入。')+' 未生成副本。';
        }
      }finally{if(valid())copyButton.disabled=false}
    }
    const path='/api/runs/'+encodeURIComponent(run.runId)+'/supplements';
    const headers={'Content-Type':'application/json','X-Input-Version':run.inputVersion};
    const components=[source,updated,fetched,...values.map(r=>r.input),preview,confirm,demo,clear,undo,
      download,choose,upload,revert,copyButton,localFile].filter(Boolean);
    let beforeSheet;
    function showBatch(text,state=''){
      feedback.textContent=text;
      feedback.dataset.state=state;
    }
    function saveSheet(){
      if(!live()||submitting)return;
      try{
        const link=document.createElement('a');
        const address=URL.createObjectURL(new Blob([reviewSheet(run)],{type:'text/csv;charset=utf-8'}));
        link.download='review-'+run.runId.slice(4,12)+'.csv';
        link.href=address;
        try{link.click()}finally{setTimeout(()=>URL.revokeObjectURL(address),1200)}
        showBatch('清单包含 '+values.length+' 个待核对位置。原表数值和草稿都未写入。');
      }catch{showBatch('清单生成失败，请重新打开报告。','error')}
    }
    function revertSheet(){
      if(!live()||submitting||!beforeSheet)return;
      const saved=beforeSheet;
      edit();restore(saved);remember();
      showBatch('已撤销本次填入，原有内容已保留。');
    }
    upload.addEventListener('change',async()=>{
      const file=upload.files[0];
      upload.value='';
      if(!file||submitting||!live())return;
      edit();
      const ticket=epoch;
      preview.disabled=true;
      showBatch('正在本地核对报告、日期、指标和填入值…');
      try{
        if(!/\.csv$/i.test(file.name)||file.size>128*1024)throw Error('请使用 128 KiB 以内的 CSV 清单。');
        const raw=await readFile(file);
        if(!live()||epoch!==ticket||submitting)return;
        const saved=copy();
        const {fills,same,blanks}=planSheetFill(raw,run,saved.entries);
        const count=Object.keys(fills).length;
        if(count){
          beforeSheet=saved;
          cleared=undefined;
          restore({...saved,entries:{...saved.entries,...fills}});
          remember();
          revert.hidden=false;
        }
        const skipped=[blanks?blanks+' 处空白':'',same?same+' 条相同值':''].filter(Boolean);
        showBatch('填入 '+count+' 条'+(skipped.length?'，跳过 '+skipped.join('、'):'')+'。请核对来源和时间，预览后再提交。');
      }catch(error){
        if(live()&&epoch===ticket)showBatch((error.message||'清单读取失败')+' 未填入本批数据。','error');
      }finally{if(live()&&epoch===ticket&&!submitting)preview.disabled=false}
    });
    function announce(text,state=''){
      message.dataset.state=state; message.textContent=text;
    }
    function edit(){
      if(submitting)return;
      epoch++;
      beforeSheet=undefined;
      revert.hidden=true;
      showBatch('');
      draft=null;
      preview.disabled=false;
      proposal.hidden=true;
      summary.replaceChildren();
      announce('');
    }
    let cleared;
    const fieldKey=slot=>slot.observedDate+'|'+slot.metric;
    function copy(){
      return {source:source.value,updated:updated.value,fetched:fetched.value,
        entries:Object.fromEntries(values.filter(({input})=>input.value!=='').map(({slot,input})=>[fieldKey(slot),input.value]))};
    }
    function restore(saved){
      source.value=saved?.source??'';
      updated.value=saved?.updated??'';
      fetched.value=saved?.fetched??'';
      for(const {slot,input} of values)input.value=saved?.entries?.[fieldKey(slot)]??'';
    }
    function remember(recovered=false){
      if(!live()||submitting)return;
      const next=copy();
      const used=!!(next.source||next.updated||next.fetched||Object.keys(next.entries).length);
      if(used)drafts.save(run,next);
      else drafts.forget(run);
      notice.textContent=recovered?'已恢复补查草稿。请核对内容并重新预览。':
        used?'草稿只保留在本页面，刷新或关闭后清空。':cleared?'草稿已清空，离开报告前可撤销。':'';
      if(demo)demo.hidden=used;
      clear.hidden=!used;
      undo.hidden=!cleared;
      tools.hidden=!used&&!cleared;
      help.textContent=timeExplanation(updated.value,fetched.value)+'来源或时间不同的记录请分批补查。';
    }
    function reset(recover){
      if(submitting||!live())return;
      const prev=recover?cleared:null;
      cleared=recover?undefined:copy();
      edit();restore(prev);remember(recover);
    }
    form.addEventListener('input',event=>{
      if(event.target===upload||event.target===localFile||submitting||!live())return;
      cleared=undefined;
      edit();remember();
    });
    const saved=drafts.get(run);
    if(saved){restore(saved);details.open=true;}
    remember(!!saved);
    function fill(example){
      if(submitting||!live()||drafts.has(run))return;
      cleared=undefined;
      edit();
      source.value=example.source;
      updated.value=dateTime(example.sourceUpdatedAt);
      fetched.value=dateTime(example.fetchedAt);
      for(const {slot,input} of values){
        const row=example.entries.find(e=>slot.metric===e.metric&&slot.observedDate===e.observedDate);
        input.value=row===undefined?'':String(row.value);
      }
      remember();
      announce('已填入演示用的假设值，可修改后再预览。');
    }
    function read(){
      const entries=values.filter(r=>r.input.value!=='').map(({slot,input})=>({
        metric:slot.metric,observedDate:slot.observedDate,value:input.valueAsNumber}));
      if(!entries.length)throw Error('请至少填写一项已核实的数据。');
      if(!source.value.trim())throw Error('请填写数据来源。');
      const sourceUpdatedAt=localInputToIso(updated.value,'原表更新时间'),fetchedAt=localInputToIso(fetched.value,'获取时间');
      if(Date.parse(sourceUpdatedAt)>Date.parse(fetchedAt))throw Error('获取时间应在原表更新之后。');
      if(entries.some(e=>e.observedDate>sourceUpdatedAt.slice(0,10)))throw Error('原表更新时间早于所填经营日的 UTC 零点，请核对日期与时区。');
      return {source:source.value.trim(),sourceUpdatedAt,fetchedAt,entries};
    }
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(preview.disabled||submitting||!live())return;
      let payload;
      try{payload=read()}catch(error){announce(error.message,'error');return}
      edit();
      const ticket=epoch;
      preview.disabled=true;
      announce('正在核对原始版本与补查范围…');
      const body=JSON.stringify(payload);
      try{
        const data=await request(path+'/preview',{method:'POST',headers,body},10000);
        if(!live()||epoch!==ticket)return;
        if(data.parentVersion!==run.inputVersion||data.parentRunId!==run.runId||!version.test(data.inputVersion)||
            !version.test(data.intentVersion)||data.changes?.length!==payload.entries.length||
            !payload.entries.every(e=>data.changes.some(c=>c.observedDate===e.observedDate&&c.metric===e.metric)))throw Error('mismatch');
        const expected=await browserVersion(['supplement',run.runId,run.inputVersion,data.inputVersion,payload]);
        if(!live()||epoch!==ticket)return;
        if(data.intentVersion!==expected)throw Error('mismatch');
        draft={...data,body};
        describeCopy();
        node(summary,'strong','共补充 '+payload.entries.length+' 条 · '+payload.source);
        for(const e of payload.entries)node(summary,'p',e.observedDate+'　'+metrics[e.metric]+'　'+e.value+(e.metric==='promotion_active'?'':' '+units[e.metric]));
        announce('确认后将新建报告，请核对日期和数值。');
        proposal.hidden=false;
      }catch(error){
        if(live()&&epoch===ticket)announce(error.message==='mismatch'?'预览与本次补查内容不一致，请重新预览。':
          errorMessage(error,false)+requestReference(error),'error');
      }finally{if(live()&&epoch===ticket)preview.disabled=false}
    });
    async function publish(){
      if(!draft||submitting||!live())return;
      try{
        if(JSON.stringify(read())!==draft.body)throw Error();
      }catch{edit();announce('内容已变化，请重新预览。','error');return}
      const {intentVersion,inputVersion,body}=draft,key=requestKey(intentVersion);
      if(!key){announce(pendingLimit,'error');return}
      submitting=true;
      copyTicket++;
      copyNote.textContent='';
      components.forEach(el=>el.disabled=true);
      announce('正在提交复核…');
      try{
        const child=await request(path,{method:'POST',body,headers:{...headers,
          'X-Revision-Version':inputVersion,'Idempotency-Key':key}},15000);
        if(child.parentRunId!==run.runId||child.inputVersion!==inputVersion||!runId.test(child.runId))throw Error('mismatch');
        closeRequest(intentVersion,key);
        drafts.forget(run);
        refresh();
        if(live())open(child.runId,inputVersion);
      }catch(error){
        if([400,403,409,410,412,413,415,422,428].includes(error.status))closeRequest(intentVersion,key);
        const refusal=capacityRefusal(error,intentVersion,key);
        if(live())announce((refusal||errorMessage(error,true))+requestReference(error),'error');
      }finally{
        releaseRequest(intentVersion,key);
        if(live()){submitting=false;components.forEach(el=>el.disabled=false)}
      }
    }
  }
  render.hasDraft=drafts.has;
  return render;
}
