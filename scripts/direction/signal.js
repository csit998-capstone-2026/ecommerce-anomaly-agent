// This file is shared by the browser and the study. No random labels, raw
// product table, quotes, or counterfactual inputs are available to this stage.
const MS=86400000;
const units={visitors:'visitors',units_sold:'items',stock_on_hand:'items',paid_orders:'orders'};
const primary=['traffic_decline','conversion_decline'];
const text=s=>typeof s==='string'&&s.trim().length>0;
function instant(s){
  if(!text(s)||!/^\d{4}-\d\d-\d\d$/.test(s))return NaN;
  const at=Date.parse(s);
  return Number.isFinite(at)&&new Date(at).toISOString().startsWith(s)?at:NaN;
}
function range(w){
  const start=instant(w?.start),len=(instant(w?.end)-start)/MS+1;
  if(!(len>=7&&len<=56&&len%7===0))return;
  return Array.from({length:len},(_,i)=>{
    const d=new Date(start+MS*i);
    return {date:d.toISOString().slice(0,10),weekday:d.getUTCDay()};
  });
}
function calendar(scope){
  const before=range(scope.baselineWindow),after=range(scope.anomalyWindow);
  if(!before||!after||before.at(-1).date>=after[0].date)return;
  return {before,after};
}
const ratio=(a,b)=>b===0n?null:Number(a)/Number(b);
const down=(a,b)=>b>0n&&100n*a<=85n*b;
function measure(days,weeks,hasOrders,traffic,weekday=-1){
  let baseU=0n,currentU=0n,bU=0n,aU=0n,bV=0n,aV=0n,bO=0n,aO=0n,gain=0n;
  let stockDays=0,zeros=0,restocked=false;
  for(const d of days){
    if(d.weekday===weekday)continue;
    baseU+=d.ref.u;currentU+=d.u;
    if(d.zero){zeros++;continue}
    if(zeros)restocked=true;
    stockDays++;bU+=d.ref.u;aU+=d.u;
    bV+=d.ref.v;aV+=d.v;
    if(hasOrders){bO+=d.ref.o;aO+=d.o}
    const missing=d.ref.v-d.v*weeks;
    if(missing>0n)gain+=missing;
  }
  const drop=baseU-currentU*weeks,fall=drop>0n&&bU>aU*weeks;
  const less=fall&&down(aV*weeks,bV);
  const joint=less&&hasOrders&&aO>=10n&&bO>=20n*weeks&&down(aO*bV,bO*aV);
  const trigger=less&&down(aU*bV,bU*aV);
  const late=traffic&&fall&&zeros>0&&!restocked&&aV*weeks<bV&&
    gain*aU>0n&&2n*gain*aU<drop*aV;
  return {weekday,joint,late,trigger,stockDays,zeros,restocked,
    drop:ratio(drop,weeks),gap:ratio(gain,weeks),extra:ratio(gain*aU,weeks*aV),
    baseUnits:ratio(baseU,weeks),units:Number(currentU),
    baseStockUnits:ratio(bU,weeks),stockUnits:Number(aU),
    baseVisits:ratio(bV,weeks),visits:Number(aV),visitRatio:ratio(aV*weeks,bV),
    yieldRatio:ratio(aU*bV,bU*aV),rateRatio:hasOrders?ratio(aO*bV,bO*aV):null,
    baseOrders:hasOrders?ratio(bO,weeks):null,orders:hasOrders?Number(aO):null};
}

export function reviewDirection(report){
  const direction=report?.ranking?.[0]?.cause;
  if(report?.verification?.status!=='supported'||!primary.includes(direction))return {status:'other'};
  const {diagnosisCase:scope,queriedMetrics:queries,observations:obs}=report;
  const ids=['caseId','skuId','storeId'];
  if(!scope||!ids.every(k=>text(scope[k]))||!Array.isArray(queries)||!Array.isArray(obs))return {status:'scope'};
  const periods=calendar(scope);
  if(!periods)return {status:'window'};
  const {before,after}=periods;
  const map=new Map([...before,...after].map(d=>[d.date,{}]));
  for(const r of obs){
    if(!r||!ids.every(k=>r[k]===scope[k])||!queries.includes(r.metric)||!map.has(r.observedDate))
      return {status:'scope'};
    const key=r.metric;
    if(!Object.hasOwn(units,key))continue;
    const item=map.get(r.observedDate);
    const valid=r.status==='ok'&&r.unit===units[key]&&Number.isSafeInteger(r.value)&&r.value>=0&&
      text(r.sourceUpdatedAt)&&Date.parse(r.sourceUpdatedAt)>=Date.parse(r.observedDate);
    const equal=!Object.hasOwn(item,key)||item[key]===r.value;
    item[key]=valid&&equal?r.value:null;
  }
  const all=[...before,...after];
  const missing=key=>all.find(d=>map.get(d.date)[key]==null);
  for(const metric of ['units_sold','visitors','stock_on_hand']){
    if(!queries.includes(metric))return {status:'unread',metric};
    const invalid=missing(metric);
    if(invalid)return {status:'quality',metric,date:invalid.date};
  }
  const invalidOrder=missing('paid_orders');
  const orders=!queries.includes('paid_orders')?'unread':invalidOrder?'incomplete':'ok';
  const hasOrders=orders==='ok',weeks=BigInt(before.length/7);
  const refs=Array.from({length:7},()=>({u:0n,v:0n,o:0n}));
  const active=new Set(),days=[];
  for(const {date,weekday} of all){
    const {units_sold:amount,visitors,stock_on_hand:stock,paid_orders:count}=map.get(date);
    if(!visitors)return {status:'visitors',date};
    if(count!=null&&(count>amount||count>visitors||(count===0)!==(amount===0)))return {status:'inconsistent',date};
    const base=date<=scope.baselineWindow.end;
    if(!stock&&(base||amount!==0))return {status:'inventory',date};
    const ref=refs[weekday],u=BigInt(amount),v=BigInt(visitors),o=hasOrders?BigInt(count):0n;
    if(base){ref.v+=v;ref.u+=u;ref.o+=o}
    else{
      if(stock)active.add(weekday);
      days.push({weekday,date,zero:stock===0,u,v,o,ref});
    }
  }
  if(active.size!==7)return {status:'coverage',weekdays:active.size};
  const score=weekday=>measure(days,weeks,hasOrders,direction==='traffic_decline',weekday);
  const full=score(-1);
  if(full.drop<=0)return {status:'no-decline'};
  const checks=refs.map((_,i)=>score(i));
  const votes={joint:checks.filter(c=>c.joint).length,late:checks.filter(c=>c.late).length};
  const stable={joint:full.joint&&votes.joint>=6,late:full.late&&votes.late>=6};
  const canAsk=orders==='unread'&&!stable.late;
  return {status:'ready',direction,orders,...orders==='incomplete'&&{missingOrder:invalidOrder.date},
    full,checks,votes,stable,canAsk,askOrders:canAsk&&full.trigger,
    days:days.map(({weekday,date,zero,u,v,o,ref})=>({weekday,date,zero,
      units:Number(u),visits:Number(v),orders:hasOrders?Number(o):null,baseUnits:ratio(ref.u,weeks),
      baseVisits:ratio(ref.v,weeks),baseOrders:hasOrders?ratio(ref.o,weeks):null}))};
}
