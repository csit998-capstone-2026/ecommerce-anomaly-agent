import {METRIC_UNITS,parseCsv,metricValue} from './daily-csv.js';
import {browserVersion,snapshotDigest} from './intake.js';

const labels={
  units_sold:['销量','件'],paid_orders:['支付订单','单'],visitors:['访客','人'],
  stock_on_hand:['可售库存','件'],price:['价格','元'],promotion_active:['促销状态','0 否 / 1 是'],
};
const header=['经营日','指标','单位','核对值','序号','报告编号','输入版本'];
const line=(i,msg)=>Error('清单第 '+i+' 行'+msg+'。');
function manifest(run){
  const {runId,inputVersion,supplementPlan}=run;
  const slots=supplementPlan?.slots;
  if(!/^run-[0-9a-f-]{36}$/.test(runId)||!/^[a-f0-9]{64}$/.test(inputVersion)||
    !Array.isArray(slots)||!slots.length||slots.length>60)throw Error('当前报告没有可导出的补查项。');
  return slots.map(({observedDate:date,metric},i)=>{
    if(!/^\d{4}-\d\d-\d\d$/.test(date)||!Object.hasOwn(labels,metric))throw Error('请重新打开报告核对补查项。');
    const tag='Q'+String(i+1).padStart(2,'0');
    return {metric,key:date+'|'+metric,tag,columns:[date,...labels[metric],'',tag,runId,'v-'+inputVersion]};
  });
}
export function reviewSheet(run){
  // No user-controlled labels, paths, task titles, data sources or values in this export.
  return '\uFEFF'+[header,...manifest(run).map(r=>r.columns)].map(row=>row.join(',')).join('\r\n')+'\r\n';
}
function normalizeDate(day){
  return day.replace(/^(\d{4})\/(\d\d?)\/(\d\d?)$/,(_,y,m,d)=>y+'-'+m.padStart(2,'0')+'-'+d.padStart(2,'0'));
}
function measurement(text,metric,n){
  const value=metricValue(text,metric,n);
  const integer=metric!=='price';
  if(value===null||value>Number.MAX_SAFE_INTEGER||integer&&!/^\d+(?:\.0+)?$/.test(text)||
    value===0&&/[1-9]/.test(text))throw line(n,'不是该指标允许的数值');
  return value;
}

/** Validate every row first. Only a fully accepted batch can be applied. */
export function planSheetFill(raw,run,entries){
  const all=new Map(manifest(run).map(row=>[row.tag,row]));
  const [first,...rows]=parseCsv(raw);
  if(first.cells.length!==header.length||first.cells.some((x,i)=>x.trim()!==header[i])){
    throw Error('表头与补查模板不一致，请从本报告重新下载清单。');
  }
  const seen=new Set(),fills={};
  let blanks=0,same=0;
  for(const {line:n,cells} of rows){
    const cols=cells.map(s=>s.trim());
    if(cols.length!==header.length)throw line(n,'的列数不正确');
    const original=all.get(cols[4]);
    if(!original||seen.has(original.key))throw line(n,'序号不存在或重复');
    const {columns,key,metric}=original;
    if(cols[5]!==columns[5]||cols[6]!==columns[6])throw line(n,'来自另一份报告或输入版本');
    if(normalizeDate(cols[0])!==columns[0]||cols[1]!==columns[1]||cols[2]!==columns[2]){
      throw line(n,'的日期、指标或单位与序号不匹配');
    }
    seen.add(key);
    const text=cols[3];
    if(!text){blanks++;continue;}
    const value=measurement(text,metric,n);
    if(Object.hasOwn(entries,key)){
      if(Number(entries[key])!==value)throw line(n,'与表单已有数值冲突，请先核对');
      same++;
    }else fills[key]=String(value);
  }
  if(!same&&!Object.keys(fills).length)throw Error('请至少填入一条已核实的数值，空白仍表示未知。');
  return {fills,blanks,same};
}

// Match the full ordered input used in applySupplement. A digest of the complete
// result, including untouched and unqueried metrics, must match the preview.
export async function revisionCopy(original,preview){
  if(await browserVersion(original)!==preview.parentVersion)throw Error('原版输入与当前报告不符，请选择本报告诊断时的完整 JSON。');
  const input=structuredClone(original);
  const {schemaVersion,caseId,storeId,skuId}=input.diagnosisCase;
  const patch=JSON.parse(preview.body);
  const mismatch=()=>Error('补查后的数据与预览版本不符，请重新预览。');
  if(!patch.entries.length||patch.entries.length!==preview.changes.length)throw mismatch();
  const pending=new Map(patch.entries.map(entry=>[entry.metric+'|'+entry.observedDate,entry]));
  const source=patch.source.trim();
  for(const {metric,observedDate} of preview.changes){
    const key=metric+'|'+observedDate;
    const entry=pending.get(key);
    if(!entry||!Object.hasOwn(METRIC_UNITS,metric)||!Number.isFinite(entry.value))throw mismatch();
    pending.delete(key);
    let prior=-1;
    for(const [index,row] of input.observations.entries()){
      if(row.metric!==metric||row.observedDate!==observedDate)continue;
      if(row.status==='ok'&&!(row.sourceUpdatedAt!=null&&Date.parse(row.sourceUpdatedAt)<Date.parse(observedDate+'T00:00:00Z'))){
        throw Error('已有有效值，请先核对原表。');
      }
      if(row.source===source)prior=index;
    }
    const fresh={schemaVersion,caseId,storeId,skuId,metric,observedDate,source,
      sourceUpdatedAt:patch.sourceUpdatedAt,fetchedAt:patch.fetchedAt,value:entry.value,unit:METRIC_UNITS[metric]};
    const row={...fresh,status:'ok',observationId:'supplement-'+await snapshotDigest(JSON.stringify(fresh))};
    if(prior===-1)input.observations.push(row);
    else input.observations[prior]=row;
  }
  if(pending.size||await browserVersion(input)!==preview.inputVersion)throw mismatch();
  return input;
}

// A read-only what-if sheet. Its inputs come from the published daily projection,
// never from the original file or any indicators which the agent did not read.
const dayMs=86_400_000;
const dateStamp=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
  const stamp=Date.parse(value+'T00:00:00Z');
  return Number.isSafeInteger(stamp)&&new Date(stamp).toISOString().slice(0,10)===value?stamp:null;
};
const requiredDaily=['units_sold','visitors','stock_on_hand'];
function fullWeeks(w){
  const start=dateStamp(w?.start),end=dateStamp(w?.end);
  if(start===null||end===null||start>end)return null;
  const count=(end-start)/dayMs+1;
  return count%7?null:{start,end,count};
}
function roundRatio(a,b){
  return Number((2n*a+b)/(2n*b));
}

export function visitorSheet(board,level=100){
  if(![25,50,75,100].includes(level))return {status:'range'};
  const view=board?.run;
  for(const metric of requiredDaily){
    if(!Array.isArray(view?.queriedMetrics)||!view.queriedMetrics.includes(metric))
      return {status:'not_read',metric};
  }
  const first=fullWeeks(view?.baselineWindow),last=fullWeeks(view?.anomalyWindow);
  if(!first||!last||first.end>=last.start)return {status:'calendar'};
  if(!Array.isArray(board.series))return {status:'coverage'};
  const selected=new Map();
  for(const row of board.series){
    const stamp=dateStamp(row?.date);
    if(stamp===null||selected.has(stamp)||stamp<first.start||stamp>last.end||
       stamp>first.end&&stamp<last.start)return {status:'calendar'};
    selected.set(stamp,row);
  }
  const history=[],days=[];
  const week=Array.from({length:7},()=>({count:0,visitors:0,units:0}));
  let beforeUnits=0,beforeVisitors=0,visitors=0,units=0,allVisitors=0,tradingDays=0;
  let additions=0,fullGap=0;
  for(const period of [first,last]){
    for(let stamp=period.start;stamp<=period.end;stamp+=dayMs){
      const row=selected.get(stamp);
      if(!row)return {status:'coverage',date:new Date(stamp).toISOString().slice(0,10)};
      const {date,stock_on_hand:stock,units_sold:u,visitors:v}=row;
      for(const metric of requiredDaily){
        if(row.metricStates?.[metric]!=='ok'||!Number.isSafeInteger(row[metric])||row[metric]<0)
          return {status:'quality',date,metric};
      }
      if(!stock&&u)return {status:'stock_sales',date};
      if(!v&&u)return {status:'visit_sales',date};
      const weekday=new Date(stamp).getUTCDay(),reference=week[weekday];
      if(period===first){
        if(!stock||!v)return {status:'baseline',date};
        beforeUnits+=u;beforeVisitors+=v;
        if(!Number.isSafeInteger(beforeUnits)||!Number.isSafeInteger(beforeVisitors))return {status:'range'};
        reference.units+=u;reference.visitors+=v;reference.count++;
        history.push({date,weekday,visitors:v,units:u});
      }else{
        const target=roundRatio(BigInt(reference.visitors),BigInt(reference.count));
        const shortfall=stock?Math.max(0,target-v):0;
        const delta=roundRatio(BigInt(shortfall)*BigInt(level),100n);
        fullGap+=shortfall;additions+=delta;
        allVisitors+=v;
        if(stock){visitors+=v;units+=u;tradingDays++}
        if(![allVisitors,units,fullGap,additions].every(Number.isSafeInteger))return {status:'range'};
        days.push({date,weekday,visitors:v,units:u,closed:stock===0,target,delta});
      }
    }
  }
  const closedDays=last.count-tradingDays;
  if(tradingDays<3)return {status:'thin',tradingDays,closedDays};
  if(!beforeUnits||!visitors||!units)return {status:'denominator'};
  const gapNumerator=BigInt(beforeUnits)*BigInt(last.count)-BigInt(units)*BigInt(first.count);
  if(gapNumerator<=0n)return {status:'not_down'};
  if(!fullGap)return {status:'no_gap'};
  const gainNumerator=BigInt(units)*BigInt(additions);
  if(!Number.isSafeInteger(roundRatio(100n*gapNumerator,BigInt(first.count)))||
      !Number.isSafeInteger(roundRatio(100n*gainNumerator,BigInt(visitors))))return {status:'range'};
  const gap=Number(gapNumerator)/first.count,estimate=Number(gainNumerator)/visitors;
  return {status:'ready',beforeDays:first.count,afterDays:last.count,tradingDays,closedDays,
    beforeVisitors,beforeUnits,visitors,units,allVisitors,fullGap,gap,level,additions,estimate,
    remaining:gap-estimate,week,history,days};
}
