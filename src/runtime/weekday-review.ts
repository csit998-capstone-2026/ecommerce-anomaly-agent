import type {DiagnosisCase,Observation} from '../domain/contracts.ts';
import {predatesObservedDay} from '../algorithms/daily-observations.ts';
import {DEFAULT_MIN_SALES_DECLINE_RATIO,evaluateSales,itemBoundary} from '../algorithms/sales-screen.ts';
import {boundedRequest} from '../assistant/evidence-focus.ts';
import type {LocalReportAnswer} from '../assistant/local-report.ts';

const labels=['周一','周二','周三','周四','周五','周六','周日'];
const strategies={baseline:'按对照期天数',anomaly:'按观察期天数',equal:'共同星期等权',overlap:'按两期较少天数'};
type Method=keyof typeof strategies;
type Subtotal={n:number;units:bigint};
type Stratum={label:string;base:Subtotal;recent:Subtotal};
type MethodResult={key:Method;label:string;ratio:number;triggered:boolean;text:string};

function display(delta:number,triggered:boolean,t:number){
  if(delta===0)return '持平';
  const direction=delta<0?'下降':'上升';
  const rounded=Number((Math.abs(delta)*100).toFixed(1));
  if(delta<0&&!triggered&&rounded>=t*100)return '降幅不足 '+Number((t*100).toFixed(4))+'%';
  if(rounded===0)return direction+'不足 0.1%';
  return direction+' '+rounded.toFixed(1)+'%';
}

function compare(groups:Stratum[],method:Method,threshold:number):MethodResult{
  // Common denominator cancels from the ratio. There are at most seven
  // products and no loop over missing dates, even for sparse long periods.
  let b=0n,a=0n,scale=1n;
  for(const {base,recent} of groups){
    const u=BigInt(base.n),v=BigInt(recent.n);
    const w=method==='baseline'?u:method==='anomaly'?v:method==='equal'?1n:u<v?u:v;
    b=b*u*v+w*base.units*scale*v;
    a=a*u*v+w*recent.units*scale*u;
    scale*=u*v;
  }
  const triggered=a<=itemBoundary(b,1,1,threshold);
  const ratio=Number(a-b)/Number(b);
  return {key:method,label:strategies[method],ratio,triggered,text:display(ratio,triggered,threshold)};
}
const mean=({units,n}:Subtotal)=>n?Number(units)/n:null;
const valid=(d:string,c:DiagnosisCase)=>(d>=c.baselineWindow.start&&d<=c.baselineWindow.end)||
  (d>=c.anomalyWindow.start&&d<=c.anomalyWindow.end);

export function reviewWeekdays(scope:DiagnosisCase,observations:Observation[],threshold=DEFAULT_MIN_SALES_DECLINE_RATIO){
  const inScope=observations.filter(r=>r.metric==='units_sold'&&r.caseId===scope.caseId&&r.storeId===scope.storeId&&
    r.skuId===scope.skuId&&valid(r.observedDate,scope));
  const {triggered:rawTriggered,summary}=evaluateSales(scope,inScope,threshold);
  if(rawTriggered===null)return null;
  const week:Stratum[]=labels.map(label=>({label,base:{n:0,units:0n},recent:{n:0,units:0n}}));
  const seen=new Set<string>();
  for(const r of inScope){
    if(r.status!=='ok'||r.value===null||predatesObservedDay(r)||seen.has(r.observedDate))continue;
    seen.add(r.observedDate);
    const d=(new Date(r.observedDate+'T00:00:00Z').getUTCDay()+6)%7;
    const row=week[d]!;
    const bucket=r.observedDate<=scope.baselineWindow.end?row.base:row.recent;
    bucket.n++;
    bucket.units+=BigInt(r.value);
  }
  const common=week.filter(g=>g.base.n&&g.recent.n);
  const shared=common.length;
  const nb=common.reduce((sum,d)=>sum+d.base.n,0),na=common.reduce((sum,d)=>sum+d.recent.n,0);
  const excluded=[summary.baselineDays-nb,summary.anomalyDays-na];
  const thin=week.some(g=>g.base.n===1||g.recent.n===1);
  const days=week.map(g=>({label:g.label,baselineDays:g.base.n,anomalyDays:g.recent.n,
    baselineMean:mean(g.base),anomalyMean:mean(g.recent),common:!!(g.base.n&&g.recent.n)}));
  const base={rawTriggered,threshold,days,shared,excluded,thin};
  const inadequate=shared<4||nb*2<summary.baselineDays||na*2<summary.anomalyDays;
  const zero=common.every(g=>g.base.units===0n);
  if(inadequate||zero){
    const reason=inadequate?'至少需要四种共同星期，且覆盖各期至少一半的有效天数。':
      '两期共同星期的对照销量为零，无法计算相对变化。';
    return {...base,level:'limited' as const,headline:'星期构成暂时无法复核',
      explanation:'周一到周日中有 '+shared+' 种在两期都有记录。'+reason+(thin?'部分星期仅有一天记录。':''),
      changed:null,minimum:null,maximum:null,alternatives:[] as MethodResult[],action:'请补齐缺少的记录或延长对比期。'};
  }
  const alternatives=(Object.keys(strategies) as Method[]).map(key=>compare(common,key,threshold));
  const changed=alternatives.filter(r=>r.triggered!==rawTriggered).length;
  const level=changed===4?'reversal' as const:changed?'sensitive' as const:'stable' as const;
  const headline=level==='stable'?'换用四种星期构成，判断一致':
    level==='reversal'?'星期构成改变了门槛判断':'门槛判断受星期构成影响';
  const thresholdLabel=Number((threshold*100).toFixed(4))+'%';
  const reading='按有记录的日期，降幅'+(rawTriggered?'达到':'未达到')+' '+thresholdLabel+'。';
  const result=level==='stable'?'4 种可比构成均与原判断一致。':
    level==='reversal'?'4 种可比构成均'+(rawTriggered?'未达到':'达到')+'该门槛。':
    '4 种可比构成中有 '+changed+' 种改变了判断。';
  const explanation=reading+result+(thin?'部分星期仅有一天记录。':'');
  const action=level!=='stable'?'先核对是否漏记日期，再结合活动和营业安排判断。':
    thin?'建议增加可比较的星期样本。':'';
  const ratios=alternatives.map(x=>x.ratio);
  return {...base,level,headline,alternatives,minimum:Math.min(...ratios),maximum:Math.max(...ratios),
    changed,explanation,action};
}
export type WeekdayReview=ReturnType<typeof reviewWeekdays>;

export function weekdayQuestion(review:WeekdayReview|undefined,message:string):LocalReportAnswer|undefined{
  const q=message.normalize('NFKC');
  if(!/(按星期|星期构成|星期结构|星期分布|可比星期|星期差异|工作日和周末|weekday mix)/i.test(q)||
    boundedRequest(q)||/库存|访客|价格|流量|转化|促销|调价|改价|降价|补货/.test(q))return;
  const text=review?review.headline+'。'+review.explanation+review.action+'复核只比较有记录的日期，缺失日没有按零计算。':
    '原销量数据不可比，无法按星期复核。请先核对销量记录、日期和对照期。';
  return {mode:'local-report',answer:text,referenceIds:[],suggestions:['异常判断有多稳定？','销量下降了多少？','还需要补查哪些数据？']};
}
