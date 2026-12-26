import { describeFigure, type OperatorFigures } from './measurements.ts';
import type { DiagnosisReport } from '../agent/diagnose.ts';
import type { ScreenReview } from './screen-review.ts';
import type {CompletionView} from './completion-view.ts';
import type { WeekdayReview } from './weekday-review.ts';
import type { Revision } from './supplements.ts';
import type { BusinessOutcome } from './business-state.ts';
import type { DateWindow, Evidence } from '../domain/contracts.ts';

type Result=DiagnosisReport&{runId:string;inputVersion:string;sourceDeclaration?:{catalogMatch?:string};outcome:BusinessOutcome;revision?:Revision;figures?:OperatorFigures;sensitivity?:ScreenReview;weekdays?:WeekdayReview;completion?:CompletionView};

export const briefPolicy="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'";
const encode=(value:string)=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('"','&quot;').replaceAll("'","&#39;");
const dateRange=(period:DateWindow)=>period.start+' 至 '+period.end;
const dateCount=(period:DateWindow)=>(Date.parse(period.end)-Date.parse(period.start))/86400000+1;
const quantity=(v:number|null)=>v===null?'待核对':v.toLocaleString('zh-CN',{maximumFractionDigits:2});
const labels:Record<BusinessOutcome,string>={
  normal:'未达到异常阈值',joint:'多项指标同期下降',investigate:'有依据的排查方向',
  incomparable:'销量暂不可比',uncertain:'暂不归因',
};
const names={stockout:'可售库存',traffic_decline:'访客流量',price_or_promotion_change:'价格或促销',
  conversion_decline:'支付转化'};

const styles=`
@page {size:A4 portrait;margin:15mm 16mm}
*{box-sizing:border-box}
body{font:15px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
  color:#172f50;background:#eef2f7;margin:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
main{background:#fff;max-width:850px;padding:48px;margin:24px auto}
header,footer,.line,.pair{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
header{border-bottom:3px solid #234bb5;padding-bottom:12px;color:#234bb5;font-size:14px;font-weight:700}
header span,.muted,footer{color:#536883;font-size:13px;font-weight:400}
h1{font-size:30px;margin:20px 0 4px;letter-spacing:-1px}
h2{font-size:18px;margin:24px 0 10px}
p{margin:5px 0}
.block{background:#eff5ff;border-left:4px solid #315ec2;padding:14px 18px;margin-top:18px}
.block strong{font-size:18px;color:#16428f}
.pair div{flex:1 1 245px;border:1px solid #d2deef;border-radius:8px;padding:12px 16px}
.pair b{display:block;font-size:24px}
.value{color:#173e9b;font-size:26px}
li{border-top:1px solid #dce4ed;padding:9px 0;list-style:none}
ul{padding:0;margin:0}
li b{display:block;color:#2e4e73}
footer{border-top:1px solid #a6b8d0;padding-top:10px;margin-top:22px;align-items:flex-start}
.block,.pair div,li,footer{break-inside:avoid}
h1,h2{break-after:avoid}
@media screen and (max-width:620px){main{margin:0;padding:20px}h1{font-size:24px}.value{font-size:22px}}
@media print{body{background:#fff;font-size:10.5pt;line-height:1.55;print-color-adjust:exact}
 main{max-width:none;padding:0;margin:0}header,footer,.muted{font-size:9pt}
 h1{font-size:21pt;margin-top:13pt}h2,.block strong{font-size:13pt}
 h2{margin:12pt 0 6pt}li{padding:5pt 0}.block{padding:8pt 11pt;margin:10pt 0}
 .pair{display:grid;grid-template-columns:1fr 1fr;gap:10pt}.pair div{padding:8pt 10pt}.pair b{font-size:15pt}
 footer{margin-top:12pt;padding-top:6pt}.value{font-size:18pt}}
`;

function provenance(report:Result){
  if(report.synthetic===true)return '合成数据 · 演示与验证使用';
  if(report.sourceDeclaration?.catalogMatch==='uci-online-retail-201109')
    return '与内置公开汇总一致 · Chen (2015), UCI Online Retail, DOI 10.24432/C5BW33 · CC BY 4.0';
  if(report.provenance?.includes('10.24432/C5BW33'))
    return '含 UCI 来源声明 · 内容未经核验 · Chen (2015), Online Retail, DOI 10.24432/C5BW33 · CC BY 4.0';
  return report.synthetic===false?'上传者声明为非合成数据 · 来源未经核验':'用户提供 · 未声明数据性质';
}

function keyFacts(report:Result):Evidence[]{
  if(['normal','incomparable'].includes(report.outcome))return [];
  const facts=report.evidence;
  const top=report.ranking[0]?.cause;
  const candidates=[
    facts.find(e=>e.cause===top&&e.polarity==='supports'),
    facts.find(e=>e.timing?.outcome==='joint'&&e.cause!==top),
    facts.find(e=>e.temporalRole==='later_contributor'),
    facts.find(e=>e.temporalRole==='uncertain'),
    facts.find(e=>e.cause===top&&e.polarity==='contradicts'),
    facts.find(e=>e.cause==='price_or_promotion_change'&&e.eventDay===report.verification.timing?.eventDay
      &&report.verification.timing?.outcome==='before_offer'),
    facts.find(e=>e.polarity==='contradicts'),
  ];
  return [...new Set(candidates.filter((v):v is Evidence=>!!v))].slice(0,3);
}

export function renderBrief(report:Result):string{
  const {diagnosisCase:c,salesSummary:s,verification:v}=report;
  const review=report.sensitivity;
  const week=report.weekdays;
  const check=report.completion;
  const missing=check?'<p class="muted">'+encode(check.title+'。'+check.detail+check.action+check.scope)+'</p>':'';
  const calendar=week&&week.level!=='stable'?'<p class="muted">'+
    encode(week.headline+'。'+week.explanation+week.action)+'</p>':'';
  const delta=s.changeRatio===null?'暂不可比':review?.displayPercent.startsWith('不足')?
    (s.changeRatio>0?'上升':'下降')+review.displayPercent:
    (s.changeRatio>0?'+':s.changeRatio<0?'-':'')+(review?.displayPercent??(Math.abs(s.changeRatio)*100).toFixed(1)+'%');
  const note=review&&review.level!=='stable'?'<p class="muted">'+encode(review.headline+'。'+review.detail+review.action)+'</p>':'';
  const one=(label:string,period:DateWindow,days:number,value:number|null)=>
    '<div><span>'+label+'</span><b>'+quantity(value)+(value===null?'':' 件 / 日')+'</b>'+
    '<span class="muted">'+encode(dateRange(period))+'<br>有效记录 '+days+' / '+dateCount(period)+' 天</span></div>';
  // Server errors, private source metadata and arbitrary user notes are never used as narrative.
  const reason=/^补查 .+ (失败|未执行)/.test(v.reason)?'部分补查没有完成，请核对数据来源后重试。':v.reason;
  const rows=keyFacts(report).map(f=>{
    const period=f.timing?f.timing.start+' 至 '+f.timing.end:
      f.temporalRole==='uncertain'?'起跌日待补':f.eventDay||'区间对比';
    const sign=f.polarity==='supports'?'观察':'反证或限制';
    return '<li><b>'+encode(names[f.cause]+' · '+period+' · '+sign)+'</b>'+encode(f.explanation)+'</li>';
  }).join('');
  const figures=report.figures;
  const revision=report.revision;
  const history=revision?'<p class="muted">补查复核第 '+revision.sequence+' 次 · 补充 '+revision.changes.length+
    ' 条运营记录，来源未经核验 · 上版 '+encode(revision.parentVersion.slice(0,12))+' 为“'+
    labels[revision.previous.outcome]+'”</p>':'';
  const readings=figures?(['visitors','stock'] as const).filter(k=>figures[k].state==='available')
    .map(k=>'<p class="muted">'+encode(describeFigure(figures,k))+'</p>').join(''):'';
  const boundary=report.outcome==='normal'?'未触发本次下降阈值。若大促或星期分布不同，请调整对照期后另行比较。':
    report.outcome==='incomparable'?'本次无法计算可靠的降幅。缺失记录没有按零成交计算。':
    '经营记录只能支持排查方向。请复核原始导出、日期和活动口径，再做经营调整。';
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="'+encode(briefPolicy)+'">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>商品销量诊断简报</title>'+
    '<style>'+styles+'</style></head><body><main>'+
    '<header>商流诊断　/　经营简报<span>'+encode(provenance(report))+'</span></header>'+
    '<h1>商品销量诊断简报</h1><p>门店 '+encode(c.storeId)+'　·　商品 '+encode(c.skuId)+'</p>'+history+
    '<section class="block"><strong>'+labels[report.outcome]+'</strong><p>'+encode(reason)+'</p></section>'+
    '<div class="line"><h2>日均成交件数</h2><b class="value">'+delta+'</b></div>'+
    '<section class="pair">'+one('对照期',c.baselineWindow,s.baselineDays,s.baselineDailyAverage)+
      one('观察期',c.anomalyWindow,s.anomalyDays,s.anomalyDailyAverage)+'</section>'+
    missing+calendar+note+readings+(rows?'<section><h2>关键记录</h2><ul>'+rows+'</ul></section>':'')+
    '<section><h2>建议先做</h2><p>'+encode(report.recommendation)+'</p></section>'+
    '<p class="muted">'+boundary+'</p><footer><span>任务 '+encode(report.runId)+'</span><span>输入版本 '+
    encode(report.inputVersion.slice(0,12))+'</span></footer></main></body></html>';
}
