import {formFrom,rebaseDraft,phases,localDay,untilTomorrow} from './rules.js';
import {$,show,text,action,el,cards,pickRun,reference,historyView,editForm,inputState,runtime} from './views.js';
import {request,snapshotChanged,sameTotals,checkHistory,verifiedEntries,continuousPath,runs,validId,pending,remember,errorMessage} from './transport.js';

const dialog=$('#editor');
let rows=[],listEpoch=0,pageEpoch=0;
let target=null,conflict=null,working=false,unknown=pending(),retry=null,dirty=false;
let channel;
try{channel=new BroadcastChannel('commerce-followup-v1')}catch{}
const message=(node,value,isError=false)=>{
  text(node,value);show(node,!!value);$(node).toggleAttribute('data-error',isError);
};
const tell=(s,fail=false)=>message('#notice',s,fail);
function feedback(s,fail=false){
  message('#feedback',s,fail);$('#body-pane').scrollTop=0;
}
function draft(){
  return {action:$('#action').value,owner:$('#owner').value,due:$('#due').value,note:$('#note').value};
}
function lock(){
  $('#fields').disabled=!!(unknown||working||conflict);
  $('#dismiss').disabled=working;
  for(const b of document.querySelectorAll('#alerts button'))b.disabled=working;
  dialog.setAttribute('aria-busy',String(working));revisionNotice();
}
function mark(key){
  unknown=key;
  const ok=remember(key);
  if(!key)retry=null;
  return ok;
}
const observed=new Map();
let ready=false,reading=false,confirmList=true,lastRead='',calendar='',midnight,periodic;
const nowTime=()=>new Date().toLocaleTimeString('zh-CN',{hour12:false});
function render(){
  const active=document.activeElement?.dataset?.item;
  calendar=localDay();text('#desk-date',calendar);
  cards(rows,openItem,pick,calendar);
  if(active&&!dialog.open){
    const replacement=$('#items [data-item="'+active+'"]')??$('#clear-filters');
    replacement.focus({preventScroll:true});
  }
}
function calendarCheck(){
  const next=localDay();
  if(calendar!==next){
    if(ready)render();
    else{calendar=next;text('#desk-date',calendar)}
  }
  clearTimeout(midnight);
  if(!document.hidden)midnight=setTimeout(calendarCheck,untilTomorrow());
}
function known(id){return observed.get(id)??rows.find(r=>r.id===id)}
function observe(id,records){
  const original=target?.item?.id===id?target.records:[];
  checkHistory(id,records,known(id),original);
  const latest=records.at(-1);
  if(!known(id)||latest.revision>known(id).revision){
    observed.set(id,latest);confirmList=true;
  }
  return records;
}
function revisionNotice(){
  const old=target?.item,latest=old&&known(old.id);
  const newer=latest&&latest.revision>old.revision&&!unknown&&!working&&!conflict&&!$('#record').hidden;
  show('#new-revision',!!newer);
  const record=$('#record');
  if(record.hasAttribute('data-newer')!==!!newer){
    record.toggleAttribute('data-newer',!!newer);
    if(!record.hidden)inputState();
  }
  if(newer){
    const hint=latest.owner+' 已保存第 '+latest.revision+' 版（'+phases[latest.status]+'）。正在查看第 '+old.revision+' 版。';
    text('#load-revision',dirty?'载入新版并保留草稿':'查看最新记录');
    if($('#new-revision p').textContent!==hint)text('#new-revision p',hint);
  }
}
function readHealth(reason=''){
  const value=reason&&reason+(ready?' 显示上次清单。':'');
  if($('#read-health').textContent!==value)message('#read-health',value,true);
  const brief=reason?'台账更新未核实。保存前请先核对最新记录。':'';
  if($('#form-health').textContent!==brief)message('#form-health',brief,true);
}
function refresh(){return sync(true)}
function probe(){
  if(!reading&&!document.hidden)return sync(false);
}
async function sync(full){
  const n=++listEpoch;
  reading=true;
  if(full)text('#sync','正在更新');
  try{
    let stats;
    if(!full&&ready&&!confirmList){
      stats=await request('/stats');
      if(n!==listEpoch)return;
      full=!sameTotals(rows,stats);
    }else full=true;
    if(full){
      const reply=await request('');
      if(n!==listEpoch)return;
      const different=snapshotChanged(rows,reply);
      if(observed.size)snapshotChanged([...observed.values()],reply);
      if(different||!ready){
        rows=reply.items;render();
        if($('#monitor').open)text('#runtime','正在核对最新记录…');
      }
      ready=true;observed.clear();confirmList=false;revisionNotice();
    }
    if($('#monitor').open){
      if(!stats||!sameTotals(rows,stats))stats=await request('/stats');
      if(n!==listEpoch)return;
      if(!sameTotals(rows,stats)){
        confirmList=true;readHealth('台账仍在更新，稍后再次核对。');
        text('#sync','待核对');text('#runtime','清单与运行统计暂未对齐。');return;
      }
      runtime(stats);
    }
    lastRead=nowTime();text('#sync','已核对 '+lastRead);
    readHealth();
    if(!unknown)show('#notice',false);
  }catch(e){
    if(n!==listEpoch)return;
    confirmList=true;
    text('#sync','待核对');
    readHealth((lastRead?'上次核对 '+lastRead+'。':'')+errorMessage(e));
    if($('#monitor').open)text('#runtime','统计暂不可用，请刷新核对。');
  }finally{if(n===listEpoch)reading=false}
}
function watch(){
  clearInterval(periodic);clearTimeout(midnight);
  if(document.hidden)return;
  calendarCheck();periodic=setInterval(()=>{calendarCheck();void probe()},30000);
  void refresh();
}
function reset(){
  target=null;dirty=false;conflict=null;pageEpoch++;
  for(const id of ['#uncertain','#conflict','#choices','#reference','#record','#past','#report-state','#feedback'])show(id,false);
  for(const id of ['#choices','#reference','#entries','#report-state','#feedback','#conflict p'])$(id).replaceChildren();
  $('#record').reset();
  text('#edition','');text('#title','正在读取…');
  $('#body-pane').scrollTop=0;
  lock();
}
function begin(route){
  reset();
  if(!dialog.open)dialog.showModal();
  history.replaceState(null,'','/followup'+(route?'#'+route:''));
  $('#title').focus();return pageEpoch;
}
function close(){
  if(working)return;
  if(dirty&&!confirm('本次输入尚未确认保存，关闭后将清空草稿。确定关闭吗？'))return;
  reset();dialog.close();
  history.replaceState(null,'','/followup');
  if(unknown)tell('还有一次登记需要核对。打开任一事项可继续核对。',true);
}
function showUncertain(value='上次保存尚未核对。请先查询记录，避免重复登记。',canRetry=false){
  if(!dialog.open)begin('');
  if(!target)text('#title','核对保存结果');
  show('#uncertain');text('#uncertain-text',value);
  show('#repeat',canRetry&&!!retry);
  $('#body-pane').scrollTop=0;lock();
}
function stay(){
  if(working)return false;
  if(unknown){showUncertain();return false}
  return true;
}
function error(e){
  feedback(errorMessage(e),true);
  if(!target)text('#title','未能打开记录');
  if(validId(e.id)){
    const view=action('查看已有记录',()=>{
      if(!dirty||confirm('确认离开当前草稿，查看已有登记吗？'))void openItem(e.id);
    });
    $('#feedback').append(' ',view);
  }
}
async function reportStatus(source,epoch){
  try{
    const list=await runs();
    if(epoch!==pageEpoch)return;
    const kept=list.some(r=>r.runId===source.runId&&r.inputVersion===source.inputVersion&&r.status==='completed');
    if(kept){
      const a=el('a','下载原始报告 JSON');
      a.href='/api/runs/'+source.runId+'/report';a.download='';
      $('#report-state').replaceChildren(a,'　仅在原任务保留期间可用。');
    }else text('#report-state','原任务已不在近期列表，摘要和处理记录仍保留。');
  }catch{if(epoch!==pageEpoch)return;text('#report-state','暂时无法核对原报告是否保留。')}
  show('#report-state');
}
function display(records,preview=null,retained=null,via=[],changes=[]){
  const item=records.at(-1);
  const attach=!!(preview&&item);
  target={item,records,preview,via,changes};
  text('#title',attach?'关联补查':item?'查看与处理':'登记跟进');
  text('#edition',item?'':'请先核对商品与日期');
  reference(preview??item.source,attach?item.source:null,via,changes);
  historyView(records);
  if(attach&&item.status==='closed'){
    feedback('原事项已经办结。请先重新打开，再从补查报告关联。',true);
    $('#feedback').append(' ',action('查看原事项',()=>openItem(item.id)));
    return;
  }
  if(attach&&!continuousPath(item.source,via,preview)){
    feedback('原事项已有其他版本，请先核对更新。',true);
    $('#feedback').append(' ',action('查看当前版本',()=>openItem(item.id)));
    return;
  }
  void reportStatus(preview??item.source,pageEpoch);
  editForm(item,attach,retained,via.length);
  lock();
}
async function pick(){
  if(!stay())return;
  const n=begin('');
  try{
    const list=await runs();
    if(n===pageEpoch)pickRun(list,openRun);
  }catch(e){if(n===pageEpoch)error(e)}
}
async function openRun(id){
  if(!stay())return;
  const n=begin('run/'+id);
  try{
    const {source,existingId,parentId,relatedId,via=[],changes=[]}=await request('/runs/'+id);
    if(n!==pageEpoch)return;
    if(existingId)return openItem(existingId,'此版本已登记。下方为当前处理进度。');
    if(relatedId)return openItem(relatedId,'同一原表的另一份补查已有跟进。以下为已有事项，本次报告未写入。');
    if(source?.runId!==id||!Array.isArray(via)||via.length>19||(!parentId&&via.length))throw Error();
    const records=parentId?(await request('/items/'+parentId)).history:[];
    if(n===pageEpoch){
      if(parentId)observe(parentId,records);
      display(records,source,null,via,changes);
    }
  }catch(e){if(n===pageEpoch)error(e)}
}
async function openItem(id,hint=''){
  if(!stay())return;
  const n=begin('item/'+id);
  try{
    const records=(await request('/items/'+id)).history;
    if(n!==pageEpoch)return;
    display(observe(id,records));
    if(observed.has(id)&&!reading)void refresh();
    if(hint)feedback(hint);
  }catch(e){if(n===pageEpoch)error(e)}
}

async function stale(){
  const {item}=target;
  const {history:records}=await request('/items/'+item.id);
  observe(item.id,records);
  const latest=records.at(-1);
  if(latest.revision<=item.revision)throw Error('Missing version');
  conflict=records;
  text('#conflict p','你编辑的是第 '+item.revision+' 版。'+latest.owner+' 已提交第 '+latest.revision+
    ' 版（'+phases[latest.status]+'，'+(latest.due?'复查日 '+latest.due:'无复查日')+'）。最新说明为「'+latest.note+'」。请核对后再提交。');
  show('#conflict');$('#body-pane').scrollTop=0;
}
async function loadLatest(){
  const id=target?.item?.id,n=pageEpoch;
  if(!id||!stay())return;
  working=true;lock();
  try{
    const data=await request('/items/'+id);
    if(pageEpoch!==n)return;
    const h=observe(id,data.history);
    if(h.at(-1).revision<=target.item.revision)throw Error();
    conflict=h;rebase();
    void refresh();
  }catch(e){
    if(pageEpoch===n)feedback(errorMessage(e)+' 草稿已保留。',true);
  }finally{working=false;lock()}
}
function rebase(){
  if(!conflict)return;
  if(known(target.item.id)?.revision>conflict.at(-1).revision)return void loadLatest();
  const records=conflict,latest=records.at(-1);
  const edited=dirty;
  const copy=edited?rebaseDraft(target.item,latest,draft()):null;
  // A newer revision could change the source report. Never transfer an attachment silently.
  const attach=!!target.preview;
  const preview=attach&&continuousPath(latest.source,target.via,target.preview)&&latest.status!=='closed'?target.preview:null;
  const via=preview?target.via:[],changes=preview?target.changes:[];
  begin('item/'+latest.id);
  display(records,preview,copy,via,changes);dirty=edited;
  feedback((attach&&!preview?'当前已不能直接关联该补查。':'')+
    (edited?'已载入最新记录并保留草稿。请核对处理方式、经手人和日期，再确认保存。':'已载入最新记录。'));
}
async function send(operation,check=false){
  if(working)return;
  working=true;
  const saved=mark(operation.key);
  if(!check)retry=operation;
  lock();text('#save','保存中…');show('#feedback',false);
  try{
    const ack=await request(check?'/receipt':operation.path,check?{key:operation.key,data:{}}:operation);
    const records=observe(ack.id,await verifiedEntries(ack,retry));
    mark(null);dirty=false;working=false;
    void refresh();
    try{channel?.postMessage('refresh')}catch{}
    begin('item/'+ack.id);
    display(records);
    feedback((check||ack.replayed?'已找回':'已保存')+'第 '+ack.revision+' 版记录。');
  }catch(e){
    if(check||!e.status||e.status>=500||[408,429].includes(e.status)){
      const note=e.unverified||e.viewIssue?e.message:check&&e.status===404?'尚未查到该请求的记录，可再次核对。':
        e.status?errorMessage(e):'连接中断，暂时不能确定保存结果。';
      showUncertain(note+(!saved?' 请保持本页打开直至核对完成。':''),check&&e.status===404);
      return;
    }
    mark(null);show('#uncertain',false);
    if(e.code==='STALE_EDIT'){
      try{await stale()}catch{feedback('已存在更新，暂时读不到新版。请恢复连接后重试，草稿会保留。',true)}
    }else error(e);
  }finally{
    working=false;inputState();lock();
  }
}
async function compareLatest(){
  working=true;lock();
  try{await stale()}
  catch(e){feedback(errorMessage(e)+' 尚未提交，请先核对。',true)}
  finally{working=false;lock()}
}
function save(event){
  event.preventDefault();
  if(!target||conflict||!stay())return;
  if(target.item&&known(target.item.id)?.revision>target.item.revision)return void compareLatest();
  const form=draft();
  if(!form.note.trim()||!form.owner.trim()||Array.from(form.note.trim()).length>500||Array.from(form.owner.trim()).length>32){
    feedback('请填写经手人和跟进说明。姓名最多 32 字，说明最多 500 字。',true);return;
  }
  const {item,preview}=target;
  const data=formFrom(form);
  if(preview){data.runId=preview.runId;data.inputVersion=preview.inputVersion}
  if(target.via.length)data.via=target.via.map(({runId,inputVersion})=>({runId,inputVersion}));
  void send({data,path:item?'/items/'+item.id:'',id:item?.id,key:crypto.randomUUID(),revision:item?.revision});
}
function filters(status='',when=''){
  $('#phase').value=status;$('#time').value=when;render();
}
for(const b of document.querySelectorAll('[data-group]')){
  b.onclick=()=>{
    const key=b.getAttribute('aria-pressed')==='true'?'':b.dataset.group;
    if(['open','closed'].includes(key))filters(key);
    else filters('',key);
  };
}
$('#phase').onchange=()=>{
  if($('#phase').value==='closed')$('#time').value='';
  render();
};
$('#time').onchange=()=>{
  if($('#time').value&&$('#phase').value==='closed')$('#phase').value='';
  render();
};
$('#search').oninput=render;
$('#clear-filters').onclick=()=>{$('#search').value='';filters()};
$('#record').oninput=()=>{
  if(!dirty){dirty=true;revisionNotice()}
  inputState();
};
$('#action').onchange=inputState;
$('#record').onsubmit=save;
$('#pick').onclick=pick;
$('#dismiss').onclick=close;
dialog.oncancel=e=>{e.preventDefault();close()};
$('#resolve-save').onclick=()=>{if(unknown)void send({key:unknown},true)};
$('#repeat').onclick=()=>{if(unknown&&retry?.key===unknown)void send(retry)};
$('#abandon').onclick=()=>{
  if(working||!confirm('移除提醒不会撤销可能已保存的记录。请先查看最新台账，避免重复处理。确定移除吗？'))return;
  mark(null);show('#uncertain',false);lock();
  if(!target)close();
  else feedback('已移除提醒。请先核对最新记录。');
  void refresh();
};
$('#load-revision').onclick=loadLatest;
$('#rebase').onclick=rebase;
$('#refresh').onclick=refresh;
$('#monitor').ontoggle=()=>{if($('#monitor').open)void probe()};
if(channel)channel.onmessage=e=>{if(e.data==='refresh'&&!document.hidden)void refresh()};
document.addEventListener('visibilitychange',watch);
window.addEventListener('beforeunload',e=>{if(dirty&&!unknown){e.preventDefault();e.returnValue=true}});
function route(){
  if(!stay()||dirty)return;
  const [kind,id,...suffix]=location.hash.slice(1).split('/');
  if(suffix.length||!id)return;
  if(kind==='run'&&id.startsWith('run-')&&validId(id.slice(4)))void openRun(id);
  else if(kind==='item'&&validId(id))void openItem(id);
}
window.addEventListener('hashchange',route);
watch();
route();
