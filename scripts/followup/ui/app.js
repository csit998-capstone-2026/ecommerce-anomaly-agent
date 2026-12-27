import {formFrom,rebaseDraft,phases,localDay} from './rules.js';
import {$,show,text,action,el,cards,pickRun,reference,historyView,editForm,inputState,runtime} from './views.js';
import {request,verifiedEntries,continuousPath,runs,validId,pending,remember,errorMessage} from './transport.js';

const dialog=$('#editor');
let rows=[],listEpoch=0,pageEpoch=0,statsEpoch=0;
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
  dialog.setAttribute('aria-busy',String(working));
}
function mark(key){
  unknown=key;
  const ok=remember(key);
  if(!key)retry=null;
  return ok;
}
function render(){cards(rows,openItem,pick)}
async function monitor(){
  const n=++statsEpoch;
  if(!$('#monitor').open)return;
  try{
    const reply=await request('/stats');
    if(n===statsEpoch)runtime(reply);
  }catch(e){if(n===statsEpoch)text('#runtime',errorMessage(e))}
}
async function refresh(){
  const n=++listEpoch;
  text('#sync','正在更新');
  try{
    const {items}=await request('');
    if(n!==listEpoch)return;
    rows=items;render();show('#notice',false);
    text('#sync','已更新 '+new Date().toLocaleTimeString('zh-CN',{hour12:false}));
  }catch(e){
    if(n!==listEpoch)return;
    text('#sync','更新失败');
    tell(errorMessage(e)+(rows.length?' 下方仍为上次结果。':''),true);
  }
  void monitor();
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
  target={item,preview,via,changes};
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
      if(parentId&&(!records.length||records.at(-1).id!==parentId))throw Error();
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
    display(records);
    if(hint)feedback(hint);
  }catch(e){if(n===pageEpoch)error(e)}
}

async function stale(){
  const {item}=target;
  const {history:records}=await request('/items/'+item.id);
  const latest=records.at(-1);
  if(!latest||latest.revision<=item.revision)throw Error('Missing version');
  conflict=records;
  text('#conflict p','你编辑的是第 '+item.revision+' 版。'+latest.owner+' 已提交第 '+latest.revision+
    ' 版（'+phases[latest.status]+'，'+(latest.due?'复查日 '+latest.due:'无复查日')+'）。最新说明为「'+latest.note+'」。请核对后再提交。');
  show('#conflict');$('#body-pane').scrollTop=0;
}
function rebase(){
  if(!conflict)return;
  const records=conflict,latest=records.at(-1);
  const copy=rebaseDraft(target.item,latest,draft());
  // A newer revision could change the source report. Never transfer an attachment silently.
  const attach=!!target.preview;
  const preview=attach&&continuousPath(latest.source,target.via,target.preview)&&latest.status!=='closed'?target.preview:null;
  const via=preview?target.via:[],changes=preview?target.changes:[];
  begin('item/'+latest.id);
  display(records,preview,copy,via,changes);dirty=true;
  feedback((attach&&!preview?'当前已不能直接关联该补查。':'')+'已载入最新记录并保留草稿。请核对处理方式、经手人和日期，再确认保存。');
}
async function send(operation,check=false){
  if(working)return;
  working=true;
  const saved=mark(operation.key);
  if(!check)retry=operation;
  lock();text('#save','保存中…');show('#feedback',false);
  try{
    const ack=await request(check?'/receipt':operation.path,check?{key:operation.key,data:{}}:operation);
    const records=await verifiedEntries(ack,retry);
    mark(null);dirty=false;working=false;
    void refresh();
    try{channel?.postMessage('refresh')}catch{}
    begin('item/'+ack.id);
    display(records);
    feedback((check||ack.replayed?'已找回':'已保存')+'第 '+ack.revision+' 版记录。');
  }catch(e){
    if(check||!e.status||e.status>=500||[408,429].includes(e.status)){
      const note=e.unverified?e.message:check&&e.status===404?'尚未查到该请求的记录，可再次核对。':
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
function save(event){
  event.preventDefault();
  if(!target||conflict||!stay())return;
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
$('#record').oninput=()=>{dirty=true;inputState()};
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
$('#rebase').onclick=rebase;
$('#refresh').onclick=refresh;
$('#monitor').ontoggle=monitor;
if(channel)channel.onmessage=e=>{if(e.data==='refresh')void refresh()};
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh()});
window.addEventListener('beforeunload',e=>{if(dirty&&!unknown){e.preventDefault();e.returnValue=true}});
let day=localDay();
setInterval(()=>{const date=localDay();if(day!==date){day=date;render()}},30000);
function route(){
  if(!stay()||dirty)return;
  const [kind,id,...suffix]=location.hash.slice(1).split('/');
  if(suffix.length||!id)return;
  if(kind==='run'&&id.startsWith('run-')&&validId(id.slice(4)))void openRun(id);
  else if(kind==='item'&&validId(id))void openItem(id);
}
window.addEventListener('hashchange',route);
void refresh();
route();
