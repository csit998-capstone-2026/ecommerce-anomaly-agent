export const phases={pending:'待核实',working:'核实中',closed:'已办结'};
export const actionName={create:'登记跟进',start:'开始核实',note:'补充记录',finish:'办结事项',reopen:'重新打开',attach:'关联补查'};
export const timeName={today:'今天',late:'已逾期',future:'待复查',unset:'未安排',closed:'已办结'};
const causeName={traffic_decline:'访客下降',stockout:'库存不足',price_or_promotion_change:'价格或促销变化',conversion_decline:'支付转化下降'};

export function description(source){
  if(source.outcome==='investigate'&&causeName[source.cause])return '优先核对'+causeName[source.cause];
  return ({joint:'多项同时变化',normal:'未达到下降门槛',incomparable:'两期暂不可比',uncertain:'证据不足，暂缓归因'})[source.outcome]??'需人工核对';
}
export function localDay(date=new Date()){
  return [date.getFullYear(),date.getMonth()+1,date.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
}
export function bucket(row,today){
  if(row.status==='closed')return 'closed';
  if(!row.due)return 'unset';
  return row.due<today?'late':row.due>today?'future':'today';
}
export function filterRows(rows,{text='',status='',when=''},today){
  const query=text.trim().toLowerCase();
  return rows.filter(row=>{
    if(status&&(status==='open'?row.status==='closed':row.status!==status))return false;
    if(when&&bucket(row,today)!==when)return false;
    const {source:{skuId,storeId},owner,note}=row;
    return !query||[skuId,storeId,owner,note].some(s=>s.toLowerCase().includes(query));
  }).sort((a,b)=>{
    const key=r=>r.status==='closed'?'z':r.due??'x';
    return key(a)<key(b)?-1:key(a)>key(b)?1:0;
  });
}
export function allowedActions(status){
  return ({pending:['start','note'],working:['note','finish'],closed:['reopen']})[status];
}
export function formFrom({action,owner,due,note}){
  return {owner,due:action==='finish'||!due?null:due,note,...action!=='create'&&{action}};
}

export function rebaseDraft(previous,latest,draft){
  const changed=draft.due!==(previous.due??'');
  return {owner:draft.owner!==previous.owner?draft.owner:latest.owner,due:changed?draft.due:latest.due??'',
    note:draft.note,action:latest.status==='closed'?'reopen':'note'};
}

// Tomorrow can be 23 or 25 hours away around daylight saving changes.
export function untilTomorrow(now=new Date()){
  return Math.max(1,new Date(now.getFullYear(),now.getMonth(),now.getDate()+1).getTime()-now.getTime());
}
