// Also embedded verbatim (without module keywords) in each offline sheet.
export const decisionNames={normal:'未见异常下降',incomparable:'数据不可比',uncertain:'暂缓归因',single:'一项主要线索',joint:'两项同期线索'};
export const causeNames={stockout:'缺货',traffic_decline:'访客下降',conversion_decline:'支付转化下降',price_or_promotion_change:'价格或促销变化'};
export const metricNames={units_sold:'成交件数',paid_orders:'支付订单',visitors:'访客数',stock_on_hand:'可售库存',price:'价格',promotion_active:'促销'};
function exactFields(value,fields){
  return value&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).length===fields.length&&fields.every(f=>Object.hasOwn(value,f));
}
function choices(values,allowed,max=allowed.length){
  return Array.isArray(values)&&new Set(values).size===values.length&&values.length<=max&&
    values.every(v=>typeof v==='string'&&allowed.includes(v));
}
export function validateRow(item,row,complete){
  if(!exactFields(row,['id','choice','causes','keys','next'])||row.id!==item.id||
      typeof row.choice!=='string'||!(row.choice===''||Object.hasOwn(decisionNames,row.choice))||
      !choices(row.keys,item.rows.map(r=>r.id),8)||!choices(row.causes,Object.keys(causeNames),2)||
      !choices(row.next,Object.keys(metricNames)))throw Error('条目格式、记录或候选项有误。');
  const need=row.choice==='single'?1:row.choice==='joint'?2:0;
  if(row.causes.length>need)throw Error('原因数量超出选择范围。');
  if(complete){
    if(row.choice==='')throw Error('请先选择判断。');
    if(row.causes.length!==need)throw Error('还需勾选 '+(need-row.causes.length)+' 项线索。');
    if((need||row.choice==='normal')&&!row.keys.length)throw Error('请在日报中选至少一条关键记录。');
    if((need||row.choice==='normal')&&!item.rows.some(r=>row.keys.includes(r.id)&&r.state==='ok'))
      throw Error('至少需要一条有效的实测记录。');
  }
}
export function validateSheet(form,value,final=true){
  if(!exactFields(value,['packet','role','batch','final','rows'])||value.packet!==form.packet||
    value.batch!==form.batch||value.role!==form.role||value.final!==final||!Array.isArray(value.rows)||
    value.rows.length!==form.cases.length||new Set(value.rows.map(r=>r?.id)).size!==form.cases.length)
    throw Error(final?'需要本批次、指定人员的完整正式标注。':'只能恢复同一问卷导出的草稿。');
  const entries=new Map(value.rows.map(r=>[r.id,r]));
  for(const item of form.cases){
    try{validateRow(item,entries.get(item.id),final)}
    catch(error){throw Error(item.id+' · '+error.message)}
  }
  return value.rows.toSorted((a,b)=>a.id.localeCompare(b.id));
}

export function descriptive(rows,period){
  const day=new Map();
  for(const r of rows){
    if(r.state!=='ok'||r.date<period.start||r.date>period.end)continue;
    if(!day.has(r.date))day.set(r.date,new Map());
    const metrics=day.get(r.date);
    if(!metrics.has(r.metric))metrics.set(r.metric,new Set());
    metrics.get(r.metric).add(r.value);
  }
  const ratio=(field,pairedWith)=>{
    let n=0,d=0,days=0;
    for(const record of day.values()){
      const a=record.get(field),b=pairedWith?record.get(pairedWith):new Set([1]);
      if(a?.size!==1||b?.size!==1)continue;
      n+=a.values().next().value;d+=b.values().next().value;days++;
    }
    return {days,n,d};
  };
  return {days:1+(Date.parse(period.end)-Date.parse(period.start))/86400000,sales:ratio('units_sold'),
    ordersPerVisit:ratio('paid_orders','visitors'),unitsPerOrder:ratio('units_sold','paid_orders')};
}
