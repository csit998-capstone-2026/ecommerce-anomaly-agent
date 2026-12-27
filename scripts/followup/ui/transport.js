const messages={
  RUN_GONE:'原报告已不在本次服务中。请用保存的输入重新诊断。',
  RUN_PENDING:'此任务尚无可用的完成报告。请先检查诊断状态。',
  SUPERSEDED:'此报告已有后续复核。请回到工作台核对最新报告。',
  SOURCE_MISMATCH:'报告与选择的版本不一致，请重新核对商品。',
  INVALID_FORM:'请核对经手人、日期与说明。姓名最多 32 字，说明最多 500 字。',
  FORM_TOO_LARGE:'提交内容过长。请精简文字后再保存。',
  ITEM_GONE:'未找到跟进事项，请刷新列表。',
  ALREADY_REGISTERED:'同一输入版本已登记，请查看已有记录。',
  RELATED_REGISTRATION:'同一原表的另一份补查已有跟进。本次报告未写入，请先查看已有事项。',
  PATH_CHANGED:'补查顺序已变化。请从最新报告重新打开关联预览。',
  MISSING_LINK:'中间补查报告已不在本机。请按原输入重新核实，并在每次补查后及时关联。',
  PARENT_REGISTERED:'上次报告已有跟进，请在原事项中关联补查。',
  NOT_SUCCESSOR:'此次补查无法衔接当前版本。请核对门店、商品、日期和上次报告。',
  INVALID_TRANSITION:'当前状态不能执行这个操作，请查看最新记录。',
  KEY_CONFLICT:'此请求号已对应另一条记录，请核对已有结果。',
  STALE_EDIT:'已有新版本，请先核对。',REVISION_LIMIT:'此事项已达到记录条数上限。',
  ITEM_LIMIT:'台账已达到容量上限。请联系本机管理员。',
  UNKNOWN_RECEIPT:'未查到保存记录。可以再次核对，或在本页用原请求重试。',
  LEDGER_BUSY:'台账暂忙。请稍后重试。',STORAGE_UNAVAILABLE:'台账暂时不可用，请检查本机储存空间和权限。',
  SHUTDOWN:'服务正在关闭，请重启跟进版后核对。',LOCAL_ONLY:'请从跟进版本机地址重新打开。'
};

export async function request(path,write){
  const headers={'X-Followup':'1'};
  if(write){
    headers['Content-Type']='application/json';
    headers['Idempotency-Key']=write.key;
    if(write.revision)headers['If-Match']='"'+write.revision+'"';
  }
  const res=await fetch('/api/followup'+path,{headers,method:write?'POST':'GET',
    signal:AbortSignal.timeout(8000),redirect:'error',cache:'no-store',body:write?JSON.stringify(write.data):undefined});
  const body=await res.json();
  if(!res.ok){
    const err=new Error(messages[body.code]??'请求未完成，请刷新后重试。');
    err.code=body.code;err.status=res.status;err.id=body.itemId;throw err;
  }
  if(write){
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(write.key));
    const digest=[...new Uint8Array(bytes)].map(n=>n.toString(16).padStart(2,'0')).join('');
    if(res.headers.get('X-Followup-Key')!==digest||typeof body.replayed!=='boolean'||
      res.status!==(body.replayed?200:201)||path==='/receipt'&&!body.replayed)throw mismatch();
  }
  return body;
}
function mismatch(){
  return Object.assign(new Error('保存回执与这次提交不匹配。请再次核对。'),{unverified:true});
}
function continuous(before,now){
  return before&&now&&before.inputVersion===now.parentVersion&&before.skuId===now.skuId&&
    before.storeId===now.storeId&&before.synthetic===now.synthetic&&
    ['baselineWindow','anomalyWindow'].every(k=>before[k].start===now[k].start&&before[k].end===now[k].end);
}
export function continuousPath(original,via,final){
  if(!original||!final||!Array.isArray(via)||via.length>19)return false;
  const seen=new Set([original.inputVersion]);
  let before=original;
  for(const now of [...via,final]){
    if(!continuous(before,now)||seen.has(now.inputVersion))return false;
    seen.add(now.inputVersion);before=now;
  }
  return true;
}
export async function verifiedEntries(ack,operation){
  if(!validId(ack.id)||!Number.isInteger(ack.revision)||ack.revision<1)throw mismatch();
  try{
    const {history}=await request('/items/'+ack.id);
    const row=history[ack.revision-1];
    if(!row||history.some((r,i)=>r.id!==ack.id||r.revision!==i+1))throw mismatch();
    if(operation){
      const {id,data,revision}=operation;
      const via=data.via??[];
      if((id&&ack.id!==id)||ack.revision!==(revision??0)+1+via.length||row.action!==(data.action??'create')||
        row.owner!==data.owner.trim()||row.note!==data.note.replace(/\r\n/g,'\n').trim()||row.due!==data.due||
        data.inputVersion&&(row.source.inputVersion!==data.inputVersion||row.source.runId!==data.runId))throw mismatch();
      if(data.action==='attach'){
        const refs=[...via,data];
        for(const [i,ref] of refs.entries()){
          const before=history[revision+i-1],now=history[revision+i];
          if(!before||!now||now.action!=='attach'||now.owner!==row.owner||now.due!==row.due||
              now.source.runId!==ref.runId||now.source.inputVersion!==ref.inputVersion||
              !continuous(before.source,now.source)||now.status!==before.status)throw mismatch();
        }
      }
    }
    return history;
  }catch(e){
    if(e.unverified)throw e;
    throw Object.assign(new Error('目前无法核对已保存记录。请再次核对。'),{unverified:true});
  }
}
export async function runs(){
  const r=await fetch('/api/runs',{signal:AbortSignal.timeout(6000),cache:'no-store',redirect:'error'});
  if(!r.ok)throw Error();
  return (await r.json()).runs;
}

export const validId=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
export function errorMessage(err){
  return err.status?err.message:'暂时无法读取，请确认本机跟进版仍在运行并重试。';
}
const storage='commerce-followup-write-v1';
export function pending(){
  try{
    const value=sessionStorage.getItem(storage);
    return validId(value)?value:null;
  }catch{return null}
}
export function remember(key){
  try{
    if(key)sessionStorage.setItem(storage,key);
    else sessionStorage.removeItem(storage);
    return pending()===key;
  }catch{return false}
}
