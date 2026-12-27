import {onsetLabel} from '../algorithms/onset-gap.ts';
import type {DiagnosisReport} from '../agent/diagnose.ts';
import type {Cause,Evidence,Metric} from '../domain/contracts.ts';
import type {LocalReportAnswer} from './local-report.ts';

export type Focus={
  causes:Cause[];
  offer?:'price'|'promotion_active';
  against:boolean;
  limit:number;
};
const labels:Record<Cause,string>={stockout:'缺货',traffic_decline:'访客流量下降',
  conversion_decline:'支付转化下降',price_or_promotion_change:'价格或促销变化'};
const keywords:Record<Cause,RegExp>={
  stockout:/缺货|断货|无货|售罄|脱销|库存|stock[ -]?out|out of stock|inventory/,
  traffic_decline:/访客|流量|进店人数|访问量|客流|traffic|visitors?/,
  conversion_decline:/转化|成交率|下单率|conversion/,
  price_or_promotion_change:/价格|售价|提价|涨价|调价|降价|涨了价|促销|优惠|折扣|price|discount|promo/,
};

export function parseFocus(message:string):Focus|undefined{
  const q=message.normalize('NFKC').toLowerCase();
  if(/敏感|稳健|阈值|判断.*稳|单日影响|复核后|补查后|上版|两版|补充后|版本对比/.test(q))return;
  const match=q.replace(/访客(?:支付)?转化|visitor conversion/g,'转化');
  const causes=(Object.keys(keywords) as Cause[]).filter(k=>keywords[k].test(match))
    .sort((a,b)=>match.search(keywords[a])-match.search(keywords[b]));
  if(!causes.length)return;
  const against=/反证|反例|反对|不支持|反面证据|证伪|evidence against|counter.?evidence/.test(q)
    &&!/正反|支持和反|支持与反|支持.*也有反/.test(q);
  const explicit=/解释|证据|依据|是不是|是.{0,16}吗|是否|因为|导致|造成|为什么|怎么判断|主因|原因|影响|排除|支持|有关系|有关|哪个|比较|对比|还是|跟.*比|evidence|compare|contribut|cause/.test(q);
  if(!explicit&&!against)return;
  const price=/价格|售价|提价|涨价|调价|降价|涨了价|price/.test(q);
  const promo=/促销|优惠|折扣|discount|promo/.test(q);
  const offer=price===promo?undefined:price?'price':'promotion_active';
  return {causes,offer,against,limit:/只(?:看|列|要|给)(?:出)?[两2二]条|only (?:two|2)/.test(q)?2:4};
}

function dated(e:Evidence){
  return Number(!!(e.temporalRole||e.timing||(e.eventDay&&e.salesDropDay)));
}
const weight=(e:Evidence)=>e.quality*e.strength*e.temporalMatch;
function before(a:Evidence,b:Evidence){
  return dated(b)-dated(a)||weight(b)-weight(a)||(a.evidenceId<b.evidenceId?-1:a.evidenceId>b.evidenceId?1:0);
}

// At most two subjects with two polarities each. Explore <= 16 subsets. Never
// optimize using a predicted business label or expand the sealed report context.
export function selectFocused(input:readonly Evidence[],causes:readonly Cause[],limit:number):Evidence[]{
  if(!Number.isSafeInteger(limit)||limit<0||causes.length>2)throw Error('Unsupported citation scope');
  const buckets:Evidence[]=[];
  for(const cause of causes)for(const polarity of ['supports','contradicts'] as const){
    const best=input.filter(e=>e.cause===cause&&e.polarity===polarity).sort(before)[0];
    if(best)buckets.push(best);
  }
  let selected:Evidence[]=[],score:number[]=[];
  for(let mask=1;mask<(1<<buckets.length);mask++){
    const items=buckets.filter((_,i)=>mask&(1<<i));
    if(items.length>limit)continue;
    const coverage=new Set(items.map(e=>e.cause)).size;
    const values=[coverage,items.length-coverage,items.filter(e=>e.polarity==='contradicts').length,
      items.reduce((n,e)=>n+dated(e),0),items.reduce((n,e)=>n+weight(e),0)];
    const first=values.findIndex((n,i)=>n!==score[i]);
    if(!score.length||first>=0&&values[first]!>score[first]!){selected=items;score=values}
  }
  return selected;
}

function allowed(report:DiagnosisReport,focus:Focus){
  const c=report.diagnosisCase;
  const visible=new Set(report.context.items.map(e=>e.id));
  const counts=new Map<string,number>();
  for(const item of report.evidence)counts.set(item.evidenceId,(counts.get(item.evidenceId)??0)+1);
  const rows=new Map(report.observations.map(r=>[r.observationId,r]));
  const inPeriod=(date:string)=>[c.baselineWindow,c.anomalyWindow].some(w=>date>=w.start&&date<=w.end);
  return report.evidence.filter(item=>{
    if(!focus.causes.includes(item.cause)||c.caseId!==item.caseId||
      !visible.has(item.evidenceId)||counts.get(item.evidenceId)!==1||
      !item.evidenceId.startsWith('ev-'+item.cause+'-')||!/^ev-[a-z_]+-[1-9]\d{0,3}$/.test(item.evidenceId))return false;
    const h=report.ranking.find(row=>row.cause===item.cause&&row.caseId===c.caseId);
    const support=item.polarity==='supports';
    if(!h||support&&focus.against||(!support&&item.polarity!=='contradicts')||
      !(support?h.supportEvidenceIds:h.contradictionEvidenceIds).includes(item.evidenceId))return false;
    const points=item.observationIds.map(id=>rows.get(id));
    if(!points.length||points.some(r=>!r||r.caseId!==c.caseId||r.storeId!==c.storeId||
      r.skuId!==c.skuId||!inPeriod(r.observedDate)))return false;
    return item.cause!=='price_or_promotion_change'||!focus.offer||points.some(r=>r?.metric===focus.offer);
  });
}

const needed:Record<Cause,Metric[]>={
  stockout:['stock_on_hand'],traffic_decline:['visitors'],conversion_decline:['visitors','paid_orders'],
  price_or_promotion_change:['price','promotion_active'],
};
const names:Record<Metric,string>={units_sold:'成交件数',stock_on_hand:'可售库存',visitors:'访客',
  paid_orders:'支付订单',price:'商品价格',promotion_active:'促销状态'};
function unavailable(report:DiagnosisReport,cause:Cause,focus:Focus){
  const fields=cause==='price_or_promotion_change'&&focus.offer?[focus.offer]:needed[cause];
  const gaps=report.ranking.find(h=>h.cause===cause)?.missingMetrics??[];
  const pending=fields.filter(f=>!report.queriedMetrics.includes(f));
  if(pending.length)return '本次未查询'+pending.map(m=>names[m]).join('、')+'，请先核对相应报表。';
  const missing=fields.filter(f=>gaps.includes(f));
  if(missing.length)return missing.map(m=>names[m]).join('、')+'记录不足，请补齐可比数据。';
  return focus.against?'当前问答中没有可核对的直接反证。缺少反证不能证实原因。':
    '当前问答预算内没有可核对的相关证据，请打开完整报告检查数据覆盖。';
}

const reply=(answer:string,referenceIds:string[]=[]):LocalReportAnswer=>({
  mode:'local-report',answer,referenceIds,
  suggestions:['为什么销量下降？','还需要补查哪些数据？','异常判断有多稳定？'],
});
export function boundedRequest(message:string){
  const q=message.normalize('NFKC').toLowerCase();
  if(/(直接|立刻|马上|自动|帮我|执行|替我|请把|现在就|提交|请给).{0,24}(改价|调价|降价|涨价|改成|价格调|补货|下架|上架|退款|下单|删除|发货|撤销)|^(改价|补货|下架|退款|下单)(吧|[0-9]+|[。!！]?$)/.test(q)){
    return reply('当前服务只读，可以核对报告和提出排查建议。没有执行任何经营操作。');
  }
  if(/(预测|预估|明天|下周|下个?月|未来|下季度|预计).{0,24}(销量|库存|卖|成交|流量|订单|价格|销售)|(销量|销售|订单|库存|流量).{0,12}(预测|预估)|forecast/.test(q)){
    return reply('本报告只能比较已导入的两个历史时段，无法预测未来销量或库存。');
  }
}

function stockTimeline(report:DiagnosisReport,e:Evidence){
  const {eventDay:stock,salesDropDay:sales}=e;
  if(!stock||!sales||stock<=sales)return;
  const ids=new Set(e.observationIds);
  const rows=report.observations.filter(r=>ids.has(r.observationId)&&r.status==='ok');
  const hasSale=rows.some(r=>r.metric==='units_sold'&&r.observedDate===sales);
  const hasStock=rows.some(r=>r.metric==='stock_on_hand'&&r.observedDate===stock&&r.value===0);
  if(!hasSale||!hasStock)return;
  const name=(s:string)=>s.slice(0,4)===stock.slice(0,4)&&s.slice(0,4)===sales.slice(0,4)?
    Number(s.slice(5,7))+' 月 '+Number(s.slice(8,10))+' 日':s;
  return '销量从 '+name(sales)+' 开始下降，'+name(stock)+' 才记录到零库存。';
}

export function focusedAnswer(report:DiagnosisReport,focus:Focus,describe:(item:Evidence)=>string):LocalReportAnswer{
  if(focus.causes.length>2)return reply('一次最多比较两个方向。请选择缺货、流量、支付转化、价格或促销中的一项或两项。');
  const candidates=allowed(report,focus);
  const chosen=selectFocused(candidates,focus.causes,focus.limit);
  const lines:string[]=[];
  const v=report.verification;
  const lead=report.ranking[0]?.cause;
  if(!focus.against){
    const subjects=new Set(chosen.filter(e=>e.polarity==='supports').map(e=>e.cause));
    if(v.timing?.outcome==='joint'&&subjects.has('traffic_decline')&&subjects.has('conversion_decline')){
      lines.push('访客与支付转化同期下降，无法区分唯一主因。');
    }else if(v.status==='supported'&&lead&&subjects.has(lead)){
      lines.push('建议优先排查'+labels[lead]+'，仍需结合经营记录核实。');
    }else if(v.status!=='supported'&&chosen.length)lines.push('当前证据不足以确认原因。');
  }
  for(const cause of focus.causes){
    const label=cause==='price_or_promotion_change'&&focus.offer?names[focus.offer]:labels[cause];
    const items=chosen.filter(e=>e.cause===cause);
    const details:string[]=[];
    const later=items.some(e=>e.temporalRole==='later_contributor');
    const after=items.some(e=>e.temporalRole==='after_onset');
    if(later&&after&&cause==='stockout'){
      const time=stockTimeline(report,items.find(e=>e.temporalRole==='after_onset')!);
      details.push((time??'销量先降，缺货发生在后。')+'这条反证说明缺货难以解释初跌，但可能加重后续下跌。');
    }else for(const e of items){
      const late=e.eventDay&&e.salesDropDay&&e.eventDay>e.salesDropDay;
      const narrow=focus.offer&&e.explanation==='未观察到涨价或促销结束';
      const summary=narrow?(focus.offer==='price'?'未观察到涨价':'未观察到促销结束'):describe(e);
      if(e.temporalRole==='uncertain')details.push(summary+'，尚不能确定变化先后。');
      else if(e.polarity==='contradicts'&&late)details.push('销量先降，'+summary+'。这是解释初跌时需要考虑的反证。');
      else if(e.polarity==='contradicts')details.push('有一项反证。'+summary+'。');
      else if(late)details.push(summary+'，出现时间在初跌之后。');
      else details.push(summary+'。');
    }
    if(!items.length)details.push(unavailable(report,cause,focus));
    const gap=v.timingGap;
    if(gap?.cause===cause&&items.some(e=>e.temporalRole==='uncertain')&&
        (!focus.offer||cause==='stockout'||!gap.metrics||gap.metrics.includes(focus.offer))){
      const label=onsetLabel(gap,cause==='stockout'?undefined:focus.offer);
      details.push('请补齐起跌日 '+gap.day+' 的'+label+'记录，复核变化先后。');
    }
    if(items.length&&candidates.some(e=>e.cause===cause&&!items.some(c=>c.polarity===e.polarity))){
      details.push('引用条数受限，请在完整报告核对另一方向的证据。');
    }
    const result=details.join('');
    const mentions=items.length&&(result.includes(label)||
      cause==='traffic_decline'&&result.includes('访客')||
      cause==='conversion_decline'&&result.includes('转化')||
      cause==='price_or_promotion_change'&&/价格|促销|涨价/.test(result));
    lines.push(mentions?result:'关于'+label+'，'+result);
  }
  return reply(lines.join('\n'),chosen.map(e=>e.evidenceId));
}
