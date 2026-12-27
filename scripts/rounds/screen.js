// Reuse the single-file ranking for eligibility. Never modify the input file,
// add missing days, or shift a trailing product's dates back to fill a week.
export function productPairs(before,after){
  const whole=list=>{
    if(!Array.isArray(list)||list.length!==7||!Array.from(list).every(v=>Number.isSafeInteger(v)&&v>=0))
      throw Error('核对同星期两天的成交件数。');
    return list.reduce((n,x)=>n+x,0);
  };
  const B=whole(before),A=whole(after);
  if(!Number.isSafeInteger(B+A))throw Error('两周件数之和太大。');
  const daily=before.map((x,i)=>x-after[i]);
  let support=0,minimum=Infinity,at=0;
  for(let i=0;i<7;i++){
    const base=B-before[i],loss=B-A-daily[i];
    if(base>0&&10n*BigInt(loss)>=BigInt(base))support++;
    if(loss<minimum){minimum=loss;at=i}
  }
  return {minimum,support,at,daily};
}
export function compareRound(a,b){
  return b.support-a.support||b.minimum-a.minimum||b.delta-a.delta||a.before-b.before||
    (a.skuId===b.skuId?0:a.skuId<b.skuId?-1:1);
}
export function scanStore(text,csv){
  if(typeof text!=='string'||new TextEncoder().encode(text).length>1024*1024)throw Error('请选择不超过 1 MiB 的日报。');
  const original=csv.csvPriorities(text),{total,start,end,scopes,comparable,excluded}=original;
  if(!scopes.every(s=>s.storeId&&s.skuId))throw Error('巡检需要门店 ID 和商品 SKU 两列。单个商品可用原单品入口填写。');
  if(new Set(scopes.map(s=>s.storeId)).size!==1)throw Error('一次只巡检同一家门店，请按店拆分报表或使用单品入口。');
  if(total<2)throw Error('这份报表只有一个商品，请用工作台原来的单品入口。');
  const storeId=scopes[0].storeId;
  // These aliases only locate the projection after csvPriorities has validated
  // the complete header, fields, groups, dates and numbers.
  const titles={'日期':'date','店铺id':'store_id','门店id':'store_id',storeid:'store_id',
    '商品sku':'sku_id',skuid:'sku_id',sku:'sku_id','成交件数':'units_sold','访客数':'visitors',
    '支付订单数':'paid_orders','可售库存':'stock_on_hand','商品价格':'price','促销标记':'promotion_active'};
  const [head,...records]=csv.parseCsv(text);
  const cols=head.cells.map(cell=>{
    const key=cell.trim().toLowerCase(),abbr=key.replaceAll(' ','');
    return Object.hasOwn(titles,abbr)?titles[abbr]:key;
  });
  const index=Object.fromEntries(cols.map((key,i)=>[key,i]));
  const missing=Object.keys(csv.METRIC_UNITS).filter(k=>!Object.hasOwn(index,k));
  const consistent=ok=>{if(!ok)throw Error('商品或日期与筛选结果不一致，请重新选择文件。')};
  const date=n=>new Date(Date.parse(start)+n*86400000).toISOString().slice(0,10);
  const windows=end?{baselineWindow:{start,end:date(6)},anomalyWindow:{start:date(7),end}}:null;
  const selected=new Map(original.candidates.map(c=>[c.skuId,new Map()]));
  for(const {cells,line} of records){
    const row=selected.get(cells[index.sku_id]?.trim());
    if(!row)continue;
    const day=cells[index.date].trim();
    if(day<start||day>end)continue;
    consistent(cells[index.store_id]?.trim()===storeId&&!row.has(day));
    row.set(day,csv.metricValue(cells[index.units_sold],'units_sold',line));
  }
  const days=end?Array.from({length:14},(_,i)=>date(i)):[];
  const candidates=original.candidates.map(({skuId,before,after,delta})=>{
    const rows=selected.get(skuId);
    consistent(rows?.size===14&&days.every(d=>Number.isSafeInteger(rows.get(d))));
    const values=days.map(d=>rows.get(d)),left=values.slice(0,7),right=values.slice(7);
    const sum=xs=>xs.reduce((a,b)=>a+b,0);
    consistent(sum(left)===before&&sum(right)===after&&before-after===delta);
    const {minimum,support,at,daily}=productPairs(left,right);
    const influence={before:days[at],after:days[at+7],delta:daily[at]};
    return {storeId,skuId,before,after,delta,support,minimum,influence,daily};
  });
  return {storeId,total,start,end,windows,missing,comparable,excluded,candidates};
}
