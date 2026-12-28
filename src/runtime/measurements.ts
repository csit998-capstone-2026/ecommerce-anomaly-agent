import type { DiagnosisReport } from '../agent/diagnose.ts';
import type { Cause, DateWindow, Metric } from '../domain/contracts.ts';
import { dailyDisagreement, predatesObservedDay } from '../algorithms/daily-observations.ts';

/** Match the dashboard's one-row-per-day rule, including mixed stale + fresh sources. */
export function dailyProjection(observations: DiagnosisReport['observations']) {
  const byDay = new Map<string, Map<Metric, DiagnosisReport['observations']>>();
  for (const observation of observations) {
    const metrics = byDay.get(observation.observedDate) ?? new Map();
    const records = metrics.get(observation.metric) ?? [];
    records.push(observation);
    metrics.set(observation.metric, records);
    byDay.set(observation.observedDate, metrics);
  }
  const conflictedPairs = new Set<string>();
  const series = [...byDay.entries()].map(([date, metrics]) => {
    const row: Record<string, unknown> = { date };
    const metricStates: Record<string, string> = {};
    const conflictedMetrics: Metric[] = [];
    for (const [metric, records] of metrics) {
      const current = records.filter(item => !predatesObservedDay(item));
      const values = new Set(current.filter(item => item.status === 'ok').map(item => item.value));
      if (dailyDisagreement(values)) {
        row[metric] = null;
        metricStates[metric] = 'conflict';
        conflictedMetrics.push(metric);
        conflictedPairs.add(`${date}\0${metric}`);
      } else if (values.size === 1) {
        row[metric] = values.values().next().value;
        metricStates[metric] = current.length < records.length ? 'partial_stale' :
          records.some(item => item.status !== 'ok') ? 'partial' : 'ok';
      } else {
        row[metric] = null;
        metricStates[metric] = current.length < records.length ? 'stale' :
          records.some(item => item.status === 'error') ? 'error' : 'missing';
      }
    }
    row.metricStates = metricStates;
    if (conflictedMetrics.length) row.conflictedMetrics = conflictedMetrics;
    return row;
  }).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return {series, conflictedPairs};
}

type Day = ReturnType<typeof dailyProjection>['series'][number];
type State = 'available' | 'conflict' | 'zero_baseline' | 'not_read' | 'incomplete';
type Period = {days:number; total:number; value:number|null};
type Comparison = {
  state: State; before: Period; after: Period; changeRatio:number|null; citations:string[];
};
export type OperatorFigures = {
  visitors:Comparison;
  price:Comparison;
  conversion:Comparison;
  stock:{state:State;days:number;total:number;zeroDays:number|null;first:string|null;citations:string[]};
};
const length=(w:DateWindow)=>Math.round((Date.parse(w.end)-Date.parse(w.start))/86400000)+1;
const inWindow=(day:Day,w:DateWindow)=>String(day.date)>=w.start && String(day.date)<=w.end;
const current=(day:Day,m:Metric)=>typeof day[m]==='number' && Number.isFinite(day[m]);
const hasConflict=(row:Day,m:Metric)=>Array.isArray(row.conflictedMetrics)&&row.conflictedMetrics.includes(m);

/** Only generated evidence IDs leave this boundary. All source rows underlying a number
 * must be attributable to selected evidence about that same business quantity. */
function citationsFor(report:DiagnosisReport, cause:Cause, days:Day[], metrics:Metric[]) {
  const dates=new Set(days.map(row=>row.date));
  const required=new Set(report.observations.filter(row=>metrics.includes(row.metric)&&dates.has(row.observedDate)&&
    row.status==='ok'&&row.value!==null&&!predatesObservedDay(row)).map(row=>row.observationId));
  if(!required.size)return [];
  const selected=new Set(report.context?.items.map(e=>e.id)??[]);
  const ids:string[]=[];
  for(const e of report.evidence){
    if(e.cause!==cause||e.caseId!==report.diagnosisCase.caseId||!selected.has(e.evidenceId))continue;
    const before=required.size;
    for(const id of e.observationIds)required.delete(id);
    if(required.size<before)ids.push(e.evidenceId);
    if(!required.size)return ids;
  }
  return [];
}

export function operatorFigures(report:DiagnosisReport,
  series:Day[]=dailyProjection(report.observations).series):OperatorFigures {
  const {baselineWindow:baseline,anomalyWindow:recent}=report.diagnosisCase;
  const inScope=series.filter(row=>inWindow(row,baseline)||inWindow(row,recent));
  const read=new Set(report.queriedMetrics);
  const compare=(cause:Cause, metric:Metric, paired=false):Comparison=>{
    const metrics:Metric[]=paired?[metric,'visitors']:[metric];
    const queried=metrics.every(m=>read.has(m));
    const conflict=queried && inScope.some(day=>metrics.some(m=>hasConflict(day,m)));
    const days=!queried||conflict?[]:inScope.filter(day=>metrics.every(m=>current(day,m))&&
      (!paired||Number(day.visitors)>0));
    const period=(window:DateWindow):Period=>{
      const subset=days.filter(row=>inWindow(row,window));
      const numerator=subset.reduce((s,row)=>s+Number(row[metric]),0);
      const denominator=paired?subset.reduce((s,row)=>s+Number(row.visitors),0):subset.length;
      const total=length(window);
      const amount=denominator>0?numerator/denominator:NaN;
      return {days:subset.length,total,value:subset.length*2>=total&&Number.isFinite(amount)?amount:null};
    };
    const before=period(baseline),after=period(recent);
    const ratio=before.value&&after.value!==null?after.value/before.value-1:null;
    const state:State=!queried?'not_read':conflict?'conflict':before.value===0?'zero_baseline':
      !Number.isFinite(ratio)?'incomplete':'available';
    return {state,before,after,changeRatio:state==='available'?ratio:null,
      citations:state==='available'?citationsFor(report,cause,days,metrics):[]};
  };
  const stock=series.filter(row=>inWindow(row,recent));
  const checked=read.has('stock_on_hand');
  const conflict=stock.some(day=>hasConflict(day,'stock_on_hand'));
  const days=checked&&!conflict?stock.filter(row=>current(row,'stock_on_hand')):[];
  const zeros=days.filter(row=>row.stock_on_hand===0);
  return {
    visitors:compare('traffic_decline','visitors'),
    price:compare('price_or_promotion_change','price'),
    conversion:compare('conversion_decline','paid_orders',true),
    stock:{state:!checked?'not_read':conflict?'conflict':!days.length?'incomplete':'available',
      days:days.length,total:length(recent),zeroDays:days.length?zeros.length:null,
      first:zeros.length?String(zeros[0].date):null,
      citations:citationsFor(report,'stockout',days,['stock_on_hand'])},
  };
}

/** Measured changes describe the full window. Attribution can use narrower in-stock windows. */
export function describeFigure(figures:OperatorFigures, key:keyof OperatorFigures):string {
  const label={visitors:'日均访客',conversion:'每百访客支付订单数',stock:'可售库存',price:'日均商品价格'}[key];
  const state=figures[key].state;
  if(state==='not_read')return '本轮未查询计算'+label+'所需的完整指标，无法给出读数。';
  if(state==='conflict')return label+'存在同日数值冲突，请核对数据来源。';
  if(state==='incomplete')return label+'的有效记录不足，无法比较。';
  if(state==='zero_baseline')return '对照期'+label+'为零，无法计算相对变化。';
  if(key==='stock'){
    const {days,total,zeroDays,first}=figures.stock;
    return '观察期记录到零库存 '+zeroDays+' 天'+(first?'，首次记录于 '+first:'')+
      '。有效记录 '+days+' / '+total+' 天。'+(days<total?'未记录日期的库存未知。':'');
  }
  const {before,after,changeRatio:ratio}=figures[key];
  const unit={visitors:' 人',price:' 元',conversion:' 单'}[key];
  const amount=(n:number|null)=>(Number(n)*(key==='conversion'?100:1)).toLocaleString('zh-CN',{maximumFractionDigits:2})+unit;
  const change=ratio===0?'两期持平':(Number(ratio)>0?'上升 ':'下降 ')+(Math.abs(Number(ratio))*100).toFixed(1)+'%';
  const scope='对照期 '+before.days+' / '+before.total+' 天，观察期 '+after.days+' / '+after.total+' 天。';
  return label+'从 '+amount(before.value)+' 变为 '+amount(after.value)+'，'+change+'。'+scope+
    (key==='conversion'?'仅计算访客大于零且订单数有效的同日记录。':'');
}
