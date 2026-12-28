import { requestReference,matchesTask,revisionAnchor } from './runtime-ui.js';

// The tab can recover an acknowledgement without retaining the file, form or report.
const storageName='commerce-diagnosis-pending-v1';
const pending=new Map(),inFlight=new Map(),retried=new Set();
const max=24;
const digest=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const states={queued:'排队中',running:'正在诊断',completed:'已完成',cancelled:'已取消',failed:'执行失败'};
let storage=true,refresh=()=>{};
try{
  const saved=JSON.parse(sessionStorage.getItem(storageName)||'[]');
  if(Array.isArray(saved))for(const row of saved.slice(-max)){
    if(Array.isArray(row)&&typeof row[0]==='string'&&typeof row[1]==='string'&&digest.test(row[0])&&uuid.test(row[1]))
      pending.set(row[0],row[1]);
  }
}catch{storage=false}

function remember(){
  try{
    if(pending.size)sessionStorage.setItem(storageName,JSON.stringify([...pending]));
    else sessionStorage.removeItem(storageName);
    storage=true;
  }catch{storage=false}
  refresh();
}

export function pendingReceipt(version){
  return pending.has(version)&&!inFlight.has(pending.get(version));
}

// A missing acknowledgement is not permission to transmit an input again.
export function claimRequest(version){
  const old=pending.get(version);
  if(old&&inFlight.has(old))return {mode:'busy'};
  const key=requestKey(version);
  return key?{mode:old?'recover':'new',key}:{mode:'full'};
}
export const alreadyChecking='同版提交或回执仍在核对中，请稍候。';

export function requestKey(version){
  if(!pending.has(version)){
    if(pending.size>=max)return null;
    pending.set(version,crypto.randomUUID());
  }else retried.add(pending.get(version));
  const key=pending.get(version);
  inFlight.set(key,(inFlight.get(key)??0)+1);
  remember();
  return key;
}

export function closeRequest(version,key){
  if(pending.get(version)!==key)return;
  pending.delete(version);
  inFlight.delete(key);
  retried.delete(key);
  remember();
}

export function releaseRequest(version,key){
  if(pending.get(version)!==key||!inFlight.has(key))return;
  const left=inFlight.get(key)-1;
  if(left)inFlight.set(key,left);
  else{inFlight.delete(key);refresh();}
}

// Upload admission can refuse a retry before the server has checked the key.
// A busy response is final only on a unique first submission.
export function capacityRefusal(error,version,key){
  if(error?.status!==429)return;
  const known=uuid.test(error.requestId)&&['CAPACITY','KEY_CAPACITY','SHARE_CAPACITY','UPLOAD_CAPACITY'].includes(error.code);
  const first=known&&pending.get(version)===key&&!retried.has(key)&&inFlight.get(key)===1;
  if(first)closeRequest(version,key);
  if(error.code==='SHARE_CAPACITY')return '同版共享回执已达上限。'+(first?
    '本次未创建任务。请从近期任务打开已有报告，或取消勾选“优先使用相同版本的诊断”后单独运行。':
    '请先核对原提交的回执，避免重复操作。');
  const seconds=Number.isSafeInteger(error.retryAfter)&&error.retryAfter>0&&error.retryAfter<=86400?
    '约 '+error.retryAfter+' 秒后可重试。':'请稍后重试。';
  const reason=error.code==='KEY_CAPACITY'?'重复提交保护记录已满。':error.code==='UPLOAD_CAPACITY'?
    '正在接收的文件过多。':'当前任务名额已满。';
  return first?reason+'本次未创建任务。'+seconds:reason+'请先核对原提交的回执，避免重复操作。';
}
export const pendingLimit='本标签页已有 24 条待核对回执，请先在页面上方核对或忽略其中一条。';

const feedback={
  404:'服务未找到回执，无法确认当时是否已提交。请先查看近期任务。',
  409:'回执与原提交不一致，请核对近期任务，不要直接重复提交。',
  410:'任务已不在本机记录中。需要重做时，请先核对原始数据。',
  429:'服务繁忙，请稍后再次核对。',
};
function valid(result,version){
  return !!result&&Object.keys(result).length===5&&typeof result.status==='string'&&result.intentVersion===version&&
    typeof result.inputVersion==='string'&&digest.test(result.inputVersion)&&
    typeof result.runId==='string'&&result.runId.startsWith('run-')&&uuid.test(result.runId.slice(4))&&
    Object.hasOwn(states,result.status)&&
    (result.kind==='supplement'?result.inputVersion!==version:result.kind==='diagnosis'&&result.inputVersion===version);
}
export function progressed(before,after){
  return typeof after==='string'&&Object.hasOwn(states,after)&&(before===after||before==='queued'||before==='running'&&after!=='queued');
}
async function findReminder(request,version,key){
  const result=await request('/api/runs/receipt',{method:'POST',
    headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify({intentVersion:version})});
  if(!valid(result,version))throw Error('Mismatched receipt');
  return result;
}

export async function lookupReminder(request,version,key,expected,parent=null){
  const receipt=await findReminder(request,version,key);
  if(receipt.inputVersion!==expected||receipt.kind!==(parent?'supplement':'diagnosis'))
    throw Error('Wrong original request');
  return readConfirmed(request,receipt,parent);
}

export async function readConfirmed(request,receipt,parent=null){
  const task=await request('/api/runs/'+encodeURIComponent(receipt.runId),{},10000);
  if(!matchesTask(receipt.runId,task,receipt.inputVersion,parent&&revisionAnchor(parent))||
      !progressed(receipt.status,task.status)||
      (receipt.kind==='supplement')!==!!task.parentRunId)
    throw Error('Unconfirmed task');
  return task;
}

export function recoveryHint(error){
  const why=feedback[error?.status]||'未能核对原回执和任务，请稍后重试核对。';
  const path=error?.status===404||error?.status===410?
    '确认需要重新创建时，在页面上方的回执中选择“忽略”并确认。':'';
  return why+'已保留回执，没有重新提交。'+path;
}

// Keep keys and version digests out of both the page markup and the URL.
const locators=new Map();
export function locateReminder(version){
  const chosen=locators.get(version);
  if(!chosen)return;
  for(const {item,marker} of locators.values()){
    item.removeAttribute('aria-current');marker.hidden=true;
  }
  chosen.focus();
}

export function setUpReceipts(host,{request,open,changed,dismissed}){
  const list=host.querySelector('ol');
  const note=host.querySelector('p');
  let generation=0;
  refresh=()=>{
    changed?.();
    const turn=++generation;
    const rows=[...pending].filter(([,key])=>!inFlight.has(key)).reverse();
    locators.clear();
    list.replaceChildren();
    host.hidden=!rows.length;
    if(host.hidden){host.open=false;return}
    host.querySelector('summary').textContent='有 '+rows.length+' 条提交回执待核对';
    note.textContent='核对只查询本机已受理的任务，不会再次上传或提交。'+
      (storage?'提醒仅在此标签页保留，服务重启后无法找回任务。':'浏览器未允许存储，刷新后提醒将丢失。');
    rows.forEach(([version,key],i)=>{
      const li=document.createElement('li');
      const message=document.createElement('span');
      message.setAttribute('role','status');
      message.textContent=(rows.length>1?'第 '+(i+1)+' 条 · ':'')+'尚未确认提交结果';
      const marker=document.createElement('strong');
      marker.textContent='对应本次操作';marker.hidden=true;
      li.append(marker,message);
      list.append(li);
      locators.set(version,{item:li,marker,focus:()=>{
        if(turn!==generation||pending.get(version)!==key)return;
        host.open=true;
        li.setAttribute('aria-current','true');marker.hidden=false;
        const target=li.querySelector('button:not([disabled]):not([hidden])');
        (target??host.querySelector('summary')).focus({preventScroll:true});
        li.scrollIntoView({block:'center'});
      }});
      function button(attribute,text,action){
        const el=document.createElement('button');
        el.type='button';el.className='secondary-button';
        el.setAttribute(attribute,'');
        el.textContent=text;el.addEventListener('click',action);
        li.append(el);
        return el;
      }
      let sequence=0;
      const check=button('data-check-receipt','核对回执',async()=>{
        const token=++sequence;
        const live=()=>generation===turn&&token===sequence;
        check.disabled=true;
        message.textContent='正在核对…';
        try{
          const result=await findReminder(request,version,key);
          if(!live())return;
          message.textContent='已受理 · '+(result.kind==='supplement'?'补查复核':'诊断任务')+' · '+states[result.status];
          check.hidden=true;
          const show=button('data-open-receipt','查看原任务',async()=>{
            show.disabled=true;
            ignore.disabled=true;
            try{
              const reason=await open(result,live);
              if(!live())return;
              if(!reason){closeRequest(version,key);return}
              message.textContent=reason;
            }catch{
              if(live())message.textContent='任务暂时无法打开。请稍后重试。';
            }finally{
              if(live()){show.disabled=false;ignore.disabled=false}
            }
          });
          ignore.before(show);
          show.focus({preventScroll:true});
        }catch(error){
          if(live())message.textContent=(feedback[error?.status]||'未能核对，请稍后重试。')+requestReference(error);
        }finally{if(live())check.disabled=false}
      });
      const ignore=button('data-ignore-receipt','忽略',()=>{
        sequence++;
        li.replaceChildren(marker,message);
        message.textContent='只移除此提醒，不会取消或删除已受理的任务。再次提交将使用新编号。';
        button('data-confirm-ignore','确认忽略',()=>{
          if(generation!==turn||pending.get(version)!==key)return;
          closeRequest(version,key);
          if(!host.hidden)host.querySelector('summary').focus({preventScroll:true});
          dismissed?.(version);
        });
        button('data-keep-receipt','保留提醒',()=>{
          if(generation!==turn)return;
          refresh();locateReminder(version);
        }).focus({preventScroll:true});
      });
    });
  };
  refresh();
}
