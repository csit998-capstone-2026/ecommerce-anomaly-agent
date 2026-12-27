// Pure reconciliation of the current read scope. The CSV may contain many
// other products. Only actual suggestions and counts leave the worker.
const fields=['units_sold','visitors','paid_orders','stock_on_hand','price','promotion_active'];
const names=['成交件数','访客数','支付订单数','可售库存','商品价格','促销标记'];
const aliases=new Map([['日期','date'],['门店id','store_id'],['店铺id','store_id'],['storeid','store_id'],
  ['商品sku','sku_id'],['sku','sku_id'],['skuid','sku_id'],...names.map((s,n)=>[s,fields[n]])]);
const invalid=()=>Error('核实表与当前报告或补查清单不符。请重新核对。');
const key=(date,k)=>date+'/'+k;
function current(o){
  return o.status==='ok'&&o.value!==null&&o.sourceUpdatedAt&&Date.parse(o.sourceUpdatedAt)>=Date.parse(o.observedDate);
}
export function decimal(api,raw,metric,line){
  const s=raw.trim();
  if(!s)return '';
  try{
    if(s.length>128||!fields.includes(metric))throw invalid();
    const n=api.metricValue(s,metric,line);
    const [whole,frac='']=s.split('.');
    const exact=(whole.replace(/^0+(?=\d)/,'')+'.'+frac).replace(/0+$/,'').replace(/\.$/,'');
    let plain=String(n);
    const tiny=/^(\d)(?:\.(\d+))?e-(\d+)$/.exec(plain);
    if(tiny)plain='0.'+'0'.repeat(Number(tiny[3])-1)+tiny[1]+(tiny[2]??'');
    if(n>Number.MAX_SAFE_INTEGER||plain!==exact)throw invalid();
    return plain;
  }catch{
    const label=names[fields.indexOf(metric)]??'数值';
    throw Error('请核对 CSV 第 '+line+' 行的'+label+'，确认范围、单位和小数精度。');
  }
}
export function reconcile(api,r,plan,text,draft){
  if(!Array.isArray(draft)||!plan.slots.length||draft.length!==plan.slots.length||
    !draft.every(x=>typeof x==='string'&&x.length<=128))throw invalid();
  const table=api.parseCsv(text);
  const head=table[0].cells.map(value=>{
    const h=value.trim().toLowerCase();
    return aliases.get(h.replaceAll(' ',''))??h;
  });
  if(!head.every(Boolean)||head.length!==new Set(head).size)
    throw Error('核实表表头有空白或重复列名，请检查同义列。');
  const ids=['date','store_id','sku_id'],col=Object.fromEntries(head.map((k,i)=>[k,i]));
  const supplied=fields.filter(k=>head.includes(k));
  if(!ids.every(k=>head.includes(k))||!supplied.length)
    throw Error('请提供门店 ID、商品 SKU、日期和至少一项经营指标。');
  const checked=supplied.filter(k=>r.queriedMetrics.includes(k));
  const stats={other:0,outside:0,days:0,equal:0,empty:0,kept:0,later:0,
    skipped:supplied.length-checked.length,extra:head.length-supplied.length-ids.length};
  const {storeId,skuId,baselineWindow:b,anomalyWindow:a}=r.diagnosisCase;
  const dates=new Set(),seen=new Map(),positions=new Map();
  for(const x of r.observations)if(current(x)){
    const id=key(x.observedDate,x.metric);
    if(!seen.has(id))seen.set(id,new Set());
    seen.get(id).add(x.value);
  }
  plan.slots.forEach((x,i)=>positions.set(key(x.observedDate,x.metric),i));
  const conflicts=[],matches=[];
  let count=0;
  function block(kind,line,date,metric){
    count++;
    if(conflicts.length<5)conflicts.push({kind,line,date,metric});
  }
  for(const {cells,line} of table.slice(1)){
    if(cells.length!==head.length)throw Error('第 '+line+' 行的列数与表头不符。');
    const store=cells[col.store_id].trim(),sku=cells[col.sku_id].trim();
    if(!store||!sku)throw Error('请补齐第 '+line+' 行的门店 ID 和商品 SKU。');
    if(store!==storeId||sku!==skuId){stats.other++;continue}
    const date=cells[col.date].trim();
    if(!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||
      new Date(date).toISOString().slice(0,10)!==date)throw Error('第 '+line+' 行的营业日无效，请按 YYYY-MM-DD 填写。');
    if(dates.has(date))throw Error('第 '+line+' 行与前面日期重复，当前商品每个营业日只能有一行。');
    dates.add(date);
    if(![a,b].some(w=>date>=w.start&&date<=w.end)){stats.outside++;continue}
    stats.days++;
    for(const metric of checked){
      const value=decimal(api,cells[col[metric]],metric,line);
      if(value===''){stats.empty++;continue}
      const id=key(date,metric),used=seen.get(id);
      if(used){
        if(used.size===1&&used.has(Number(value)))stats.equal++;
        else block(used.size>1?'sources':'existing',line,date,metric);
        continue;
      }
      const position=positions.get(id);
      if(position===undefined){stats.later++;continue}
      if(draft[position].trim()){
        let same=false;
        try{same=decimal(api,draft[position],metric,line)===value}catch{}
        if(same)stats.kept++;else block('draft',line,date,metric);
      }else matches.push({position,line,value});
    }
  }
  if(!dates.size)throw Error('核实表没有与当前门店 ID 和商品 SKU 同时匹配的记录。');
  if(!stats.days)throw Error('本商品的核实记录均在两个诊断时段之外。');
  const selected=count?[]:matches.sort((x,y)=>x.position-y.position);
  return {stats,selected,zero:selected.filter(x=>x.value==='0').length,conflicts,count};
}

export async function matchSheet(api,agent,m){
  const size=(f,n)=>f instanceof Blob&&f.size>0&&f.size<=n*1048576;
  if(m.type!=='sheet'||!size(m.report,16))throw invalid();
  if(!size(m.sheet,1))throw Error('请选择非空且不超过 1 MiB 的 CSV 核实表。');
  const reader=agent.createSession();
  try{
    const file=new Blob([await m.report.arrayBuffer()]);
    const view=await reader.perform({type:'open',file});
    if(view.runId!==m.runId||view.inputVersion!==m.inputVersion)throw invalid();
    const report=JSON.parse(await file.text()),plan=api.buildSupplementPlan(report,view.inputVersion);
    if(!Array.isArray(m.slots)||await api.browserVersion(plan.slots)!==await api.browserVersion(m.slots))throw invalid();
    const result=reconcile(api,report,plan,await api.fileText(m.sheet),m.draft);
    return {runId:view.runId,inputVersion:view.inputVersion,result};
  }finally{reader.close()}
}
