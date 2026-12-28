// This is an explanation of the original file, never a second way to
// qualify a product. Only called after scanStore validated its scope.
export function coverageDays(text,scan,csv){
  const {start,end}=scan;
  if(!start||!end)return null;
  const days=Array.from({length:14},(_,j)=>new Date(Date.parse(start)+86400000*j).toISOString().slice(0,10));
  const [head,...rows]=csv.parseCsv(text);
  const names=head.cells.map(v=>v.trim().toLowerCase());
  const col=(field,...aliases)=>names.findIndex(v=>v===field||aliases.includes(v.replaceAll(' ','')));
  const sku=col('sku_id','skuid','sku','商品sku'),date=col('date','日期'),metric=col('units_sold','成交件数');
  if([sku,date,metric].includes(-1)||days.at(-1)!==end)throw Error('无法对应原始日报。');
  const byId=new Map(),present=new Set();
  let unreadable=0;
  for(const {cells,line} of rows){
    const skuId=cells[sku].trim(),day=cells[date].trim();
    if(!byId.has(skuId))byId.set(skuId,{skuId,values:new Map(),undated:0});
    const item=byId.get(skuId);
    if(!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||
      new Date(day).toISOString().slice(0,10)!==day){
      unreadable++;item.undated++;continue;
    }
    if(day<start||day>end)continue;
    present.add(day);
    let kind='duplicate';
    if(!item.values.has(day)){
      try{kind=csv.metricValue(cells[metric],'units_sold',line)===null?'blank':'known'}
      catch{kind='bad'}
    }
    item.values.set(day,kind);
  }
  if(scan.total!==byId.size)throw Error('请重新选择原始日报。');
  const shared=days.filter(d=>!present.has(d)),items=[],late=new Set();
  for(const {skuId,values,undated} of byId.values()){
    const item={skuId,absent:[],blank:[],bad:[],duplicate:[],n:0,undated};
    for(const day of days){
      if(!present.has(day))continue;
      const k=values.get(day)??'absent';
      if(k==='known')continue;
      item[k].push(day);item.n++;
      if(day===end)late.add(skuId);
    }
    if(item.n||undated)items.push(item);
  }
  items.sort((a,b)=>Number(late.has(b.skuId))-Number(late.has(a.skuId))||b.n-a.n||(a.skuId<b.skuId?-1:1));
  return {shared,items,unreadable};
}

export function compareOmissions(candidates,ids){
  const first=candidates.slice(0,ids.length);
  const total=(daily,start,end)=>daily.slice(start,end).reduce((a,b)=>a+b,0);
  return {out:first.filter(r=>!ids.includes(r.skuId)).map(({skuId,daily})=>
    ({skuId,first:total(daily,0,5),recent:total(daily,5,7)})),
    in:ids.filter(s=>!first.some(r=>r.skuId===s))};
}
