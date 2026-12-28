// Only daily item counts are compared. A recovered total cannot identify a causal effect.
const dayLength=86400000;
function dateMs(day){
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||day.startsWith('0000'))return NaN;
  const t=Date.parse(day);
  return Number.isFinite(t)&&new Date(t).toISOString().startsWith(day)?t:NaN;
}
function dateKey(t){
  if(!Number.isFinite(t)||t>Date.parse('9999-12-31'))throw Error('复查日期超出有效范围。');
  return new Date(t).toISOString().slice(0,10);
}
function calendarDays(period){
  const start=dateMs(period?.start),length=1+(dateMs(period?.end)-start)/dayLength;
  if(!(length>0&&length<=56&&length%7===0))throw Error('对照期和观察期各需 1 至 8 个整周，请重选日期诊断。');
  return Array.from({length},(_,i)=>dateKey(start+i*dayLength));
}
function readTime(value){
  if(typeof value!=='string'||!Number.isFinite(dateMs(value.slice(0,10)))||
      !/^.{10}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value))return NaN;
  return Date.parse(value);
}
const count=value=>Number.isSafeInteger(value)&&value>=0;
const sum=list=>list.reduce((x,y)=>x+y,0n);
const weekday=date=>new Date(date).getUTCDay();

// The caller checks the report envelope. Rebuild both windows instead of extrapolating
// averages from only the dates that were available to the original screen.
export function reference(report){
  const {diagnosisCase:scope,salesSummary:s,observations}=report;
  const {storeId,skuId,caseId,baselineWindow,anomalyWindow}=scope;
  const base=calendarDays(baselineWindow),low=calendarDays(anomalyWindow);
  if(base.at(-1)>=low[0])throw Error('观察期必须晚于对照期。');
  const days=new Set([...base,...low]),counts=new Map();
  for(const r of observations){
    if(r?.metric!=='units_sold')continue;
    const day=r.observedDate,updated=readTime(r.sourceUpdatedAt);
    if(r.storeId!==storeId||r.skuId!==skuId||r.caseId!==caseId||!days.has(day))
      throw Error('原销量记录与商品或日期不符。');
    if(r.status!=='ok'||r.unit!=='items'||!count(r.value)||
      !(updated>=dateMs(day)&&readTime(r.fetchedAt)>=updated))
      throw Error('原报告 '+day+' 的销量缺失、过期或格式不符，请先核实原日报。');
    if(counts.has(day)&&counts.get(day)!==r.value)throw Error('原报告 '+day+' 销量冲突，请先核对来源。');
    counts.set(day,r.value);
  }
  for(const date of days)if(!counts.has(date))throw Error('原报告缺少 '+date+' 的成交件数，请先补齐。');
  const byDay=Array(7).fill(0n);
  for(const date of base)byDay[weekday(date)]+=BigInt(counts.get(date));
  const total=sum(byDay),recent=sum(low.map(date=>BigInt(counts.get(date))));
  const scaled=total*BigInt(low.length),observed=recent*BigInt(base.length);
  if(!total)throw Error('原对照期没有成交，无法复查下降幅度。');
  if(observed*10n>scaled*9n||report.outcome==='normal')
    throw Error('本次仅复查原观察期日均销量降幅达到 10% 的报告。');
  if(!s||s.gap!==null||s.baselineDays!==base.length||s.anomalyDays!==low.length||
    s.baselineDailyAverage!==Number(total)/base.length||s.anomalyDailyAverage!==Number(recent)/low.length||
    s.changeRatio!==Number(observed-scaled)/Number(scaled)||report.outcome==='incomparable')
    throw Error('原报告摘要与逐日销量不一致，请重新下载报告。');
  return {storeId,skuId,baselineWindow,anomalyWindow,runId:report.runId,inputVersion:report.inputVersion,
    synthetic:report.synthetic??null,counts,total,recent,byDay,weeks:base.length/7,priorDays:low.length,
    first:dateKey(dateMs(low.at(-1))+dayLength)};
}

export function recheckPeriod(ref,start){
  const t=dateMs(start);
  if(!(t>=dateMs(ref.first)))throw Error('请选择 '+ref.first+' 或之后的有效日期。');
  return {start,end:dateKey(t+13*dayLength),skipped:(t-dateMs(ref.first))/dayLength};
}

function compareWeek(ref,days){
  const missing=days.filter(x=>x.state==='missing').map(x=>x.day);
  const unsettled=days.filter(x=>x.state==='later').map(x=>x.day);
  const result={days,missing,unsettled,flips:[],unavailable:[],total:null,crossed:null,needed:null};
  if(missing.length||unsettled.length)return result;
  const scale=10n*BigInt(ref.weeks),line=9n*ref.total;
  const n=sum(days.map(x=>x.value));
  result.total=n;
  result.crossed=scale*n>line;
  result.needed=result.crossed?0n:line/scale+1n-n;
  for(const x of days){
    const remaining=ref.total-x.base;
    x.without=remaining>0n?scale*(n-x.value)>9n*remaining:null;
    if(x.without===null)result.unavailable.push(x.day);
    else if(x.without!==result.crossed)result.flips.push(x.day);
  }
  return result;
}
function status(a,b){
  if(a.crossed===null||b.crossed===null)return 'waiting';
  if(!a.crossed)return b.crossed?'later':'below';
  if(!b.crossed)return 'relapse';
  if(a.flips.length||b.flips.length)return 'fragile';
  if(a.unavailable.length||b.unavailable.length)return 'limited';
  return 'steady';
}
export function reviewSales(ref,counts,start,settled,today){
  const period=recheckPeriod(ref,start);
  if(!(dateMs(settled)<dateMs(today)))throw Error('请填写已完整结算的截止日，最晚到本机昨天。');
  if(settled<start)throw Error('结算截止日不能早于复查起日。');
  const list=Array.from({length:14},(_,i)=>{
    const day=dateKey(dateMs(start)+dayLength*i),dow=weekday(day);
    const value=day>settled?null:counts.get(day);
    if(value!=null&&!count(value))throw Error('请检查 '+day+' 的成交件数。');
    return {day,dow,base:ref.byDay[dow],state:day>settled?'later':value==null?'missing':'ok',
      value:value==null?null:BigInt(value)};
  });
  const a=compareWeek(ref,list.slice(0,7)),b=compareWeek(ref,list.slice(7));
  return {...period,settled,weeks:[a,b],status:status(a,b),
    total:a.total===null||b.total===null?null:a.total+b.total};
}
