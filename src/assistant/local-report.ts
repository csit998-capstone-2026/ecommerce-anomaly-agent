import {onsetLabel} from '../algorithms/onset-gap.ts';
import {boundedRequest,focusedAnswer,parseFocus} from './evidence-focus.ts';
import type { ScreenReview } from '../runtime/screen-review.ts';
import type { Revision } from '../runtime/supplements.ts';
import type { BusinessOutcome } from '../runtime/business-state.ts';
import { describeFigure, type OperatorFigures } from '../runtime/measurements.ts';
import type { DiagnosisReport } from '../agent/diagnose.ts';
import type { Cause, Evidence, Metric, RankedHypothesis } from '../domain/contracts.ts';
import { predatesObservedDay } from '../algorithms/daily-observations.ts';

export interface LocalReportAnswer {
  mode: 'local-report';
  answer: string;
  referenceIds: string[];
  suggestions: string[];
}

type Topic = 'cause' | 'evidence' | 'counter' | 'advice' | 'gaps' | 'sales' | 'overview';

const CAUSE_LABELS: Record<Cause, string> = {
  stockout: '缺货',
  traffic_decline: '访客流量下降',
  conversion_decline: '支付转化下降',
  price_or_promotion_change: '价格或促销变化',
};

const METRIC_LABELS: Record<Metric, string> = {
  units_sold: '商品销量',
  paid_orders: '支付订单',
  visitors: '访客流量',
  stock_on_hand: '可售库存',
  price: '商品价格',
  promotion_active: '促销状态',
};

const REVIEW_STEPS: Record<Cause, string> = {
  stockout: '核对缺货日期、可售库存和补货到货记录',
  traffic_decline: '核对渠道访客变化、投放记录和商品曝光',
  conversion_decline: '核对商品详情页、支付链路和同口径转化率',
  price_or_promotion_change: '核对调价、促销结束时间和活动记录',
};

// Only ranker-owned sentences can be turned into user-visible summaries.
// Unknown or externally supplied explanation text is never echoed.
const EVIDENCE_SUMMARIES: Record<string, string> = {
  '连续有货日的支付转化与销量先下降，之后才发生调价或促销变化':'有货日的支付转化与销量先降，调价或促销变化发生在后',
  '在相同星期的可比有货日，支付转化与销量同步下降':'支付转化在可比有货日随销量下降',
  '在相同星期的可比有货日，访客量与销量同步下降':'访客量在可比有货日随销量下降',
  '异常期存在库存为零的记录': '异常期出现缺货记录',
  '缺货记录晚于销量开始下降': '缺货记录晚于销量下降',
  '缺货发生在初次销量下降之后，但与随后进一步下跌相符，可能是后续加重因素': '缺货可能是后续销量下跌的加重因素',
  '同日库存来源相互冲突': '同日库存记录存在冲突',
  '已查询的异常期库存均大于零': '已查库存记录不支持缺货解释',
  '基线期也处于缺货状态，单独解释新增销量下降的力度较弱': '基线期也有缺货，难以单独解释新增下降',
  '异常期访客数较基线期下降': '异常期访客流量较基线期下降',
  '流量下降晚于销量开始下降': '流量下降晚于销量下降',
  '访客数未明显下降': '访客流量未明显下降',
  '支付订单数与访客数之比下降': '同口径支付转化表现下降',
  '缺货前连续有货日的支付转化率已经下降': '在首次缺货前的连续有货日，支付转化已先下降',
  '转化率下降晚于销量开始下降': '转化下降晚于销量下降',
  '支付转化率未明显下降': '支付转化表现未明显下降',
  '异常期商品价格上涨': '异常期存在商品涨价记录',
  '涨价晚于销量开始下降': '涨价晚于销量下降',
  '基线期促销活跃，异常期促销结束': '异常期促销状态较基线期发生变化',
  '促销结束晚于销量开始下降': '促销结束晚于销量下降',
  '未观察到涨价或促销结束': '未观察到涨价或促销结束',
  '转化率下降与缺货时段重合，可能是缺货的结果，不能单独归因': '转化下降可能受到缺货影响',
  '转化率下降可能受涨价或促销结束影响，不能单独归因': '转化下降可能受到价格或促销变化影响',
};

const SUGGESTIONS: Record<Topic, string[]> = {
  counter: ['主要证据有哪些？', '还缺哪些数据？', '可以先做什么？'],
  cause: ['有哪些证据支持？', '还缺哪些数据？', '可以先做什么？'],
  evidence: ['最值得排查的原因是什么？', '有没有反对证据？', '还缺哪些数据？'],
  advice: ['最值得排查的原因是什么？', '有哪些证据支持？', '还缺哪些数据？'],
  gaps: ['有哪些证据支持？', '最值得排查的原因是什么？', '可以先做什么？'],
  sales: ['为什么销量下降？', '主要证据有哪些？', '还缺哪些数据？'],
  overview: ['最值得排查的原因是什么？', '有哪些证据支持？', '还缺哪些数据？'],
};

function topicOf(message: string): Topic {
  // Only classify the question. Its text never enters an answer or a tool call.
  const question = message.normalize('NFKC').toLowerCase();
  if (/缺口|缺失|缺少|补查|补充|还需|还要|什么数据|哪些数据|数据不足|missing|gap/.test(question)) return 'gaps';
  if (/建议|怎么办|怎么做|先做什么|如何处理|如何改善|行动|措施|策略|advice|recommend/.test(question)) return 'advice';
  if (/反证|反对|反面证据|不支持|counter.?evidence|evidence against|contradiction/.test(question)) return 'counter';
  if (/证据|依据|凭什么|怎么判断|支持|evidence|basis|proof/.test(question)) return 'evidence';
  if (/原因|为什么|为何|导致|归因|根因|cause|reason|why/.test(question)) return 'cause';
  if (/销量|成交件数|卖了|sales/.test(question) && /多少|降幅|幅度|跌幅|变化|均值|日均|几件|百分比|how much|change/.test(question)) return 'sales';
  return 'overview';
}

function readableMetric(metric: Metric | undefined): string | undefined {
  return metric && Object.hasOwn(METRIC_LABELS, metric) ? METRIC_LABELS[metric] : undefined;
}

function readableCause(cause: Cause | undefined): string | undefined {
  return cause && Object.hasOwn(CAUSE_LABELS, cause) ? CAUSE_LABELS[cause] : undefined;
}

function usableInWindow(report: DiagnosisReport, metric: Metric, window: {start:string; end:string}) {
  return report.observations.some(r => r.metric === metric && r.status === 'ok' &&
    r.value !== null && !predatesObservedDay(r) && r.observedDate >= window.start && r.observedDate <= window.end);
}

export function describeDataGaps(report: DiagnosisReport, item: RankedHypothesis): string {
  const pending = item.missingMetrics.filter(m => !report.queriedMetrics.includes(m));
  const missing = item.missingMetrics.filter(m => !pending.includes(m));
  const { baselineWindow, anomalyWindow } = report.diagnosisCase;
  if (item.cause === 'conversion_decline' && ['paid_orders','visitors'].every(m =>
    missing.includes(m as Metric) && usableInWindow(report,m as Metric,baselineWindow) &&
    usableInWindow(report,m as Metric,anomalyWindow))) {
    return '支付订单与非零访客记录在至少一期内无法按日配对';
  }
  return [pending.length ? '本次未查询' + pending.map(readableMetric).join('、') : '',
    missing.length ? '仍需核对' + missing.map(readableMetric).join('、') : ''].filter(Boolean).join('。');
}

function missingMetricLabels(report: DiagnosisReport): string[] {
  const metrics = [report.verification.nextQuery?.metric, ...(report.ranking[0]?.missingMetrics ?? [])];
  for (const metric of report.queriedMetrics) {
    if (!usableInWindow(report,metric,report.diagnosisCase.anomalyWindow)) metrics.push(metric);
  }
  return [...new Set(metrics.map(readableMetric).filter((item): item is string => !!item))];
}

function linkedEvidence(report: DiagnosisReport, leading = report.ranking[0]): Evidence[] {
  if (!leading) return [];
  const byId = new Map(report.evidence.map(item => [item.evidenceId, item]));
  const links: Array<[string, Evidence['polarity']]> = [
    ...leading.supportEvidenceIds.map(id => [id, 'supports'] as const),
    ...leading.contradictionEvidenceIds.map(id => [id, 'contradicts'] as const),
  ];
  return links.flatMap(([id, polarity]) => {
    const item = byId.get(id);
    return item && item.caseId === report.diagnosisCase.caseId && item.cause === leading.cause &&
      item.polarity === polarity ? [item] : [];
  });
}

function references(evidence: Evidence[]): string[] {
  // The ranker generates these identifiers. Observation IDs are caller-defined
  // and may themselves contain private business data, so never echo them here.
  return [...new Set(evidence.map(item => item.evidenceId).filter(id =>
    /^ev-(?:stockout|traffic_decline|conversion_decline|price_or_promotion_change)-[1-9]\d{0,3}$/.test(id)))].slice(0, 8);
}

function evidenceSummary(item: Evidence): string {
  return Object.hasOwn(EVIDENCE_SUMMARIES, item.explanation)
    ? EVIDENCE_SUMMARIES[item.explanation]!
    : item.polarity === 'supports' ? '有支持该候选的观测记录' : '有约束该候选的观测记录';
}

function gapFromVerdict(report: DiagnosisReport): string | undefined {
  if(report.verification.timingGap){
    const gap=report.verification.timingGap;
    return '请补充销量起跌日 '+gap.day+' 的'+onsetLabel(gap)+'记录，确认变化发生的先后顺序。';
  }
  if (report.salesSummary?.gap === 'zero_baseline') return '对照期日均销量为零，无法计算相对变化。请核对对照期选择。';
  switch (report.verification.salesGap) {
    case 'conflict': return '同日销量来自多个来源，数值发生冲突。请核对原始销量导出及统计口径。';
    case 'stale': return '销量快照早于所记录的经营日期。请补充覆盖两个时间窗的有效销量记录。';
    case 'missing_units': return '当前缺少足够的成交件数，请补充两个时间窗的逐日商品销量记录。';
  }
  const reason = report.verification.reason;
  // The Agent may append an adapter error to a failed-query reason. Handle that
  // envelope first, then classify only known verifier messages, never raw text.
  if (/^补查 (?:units_sold|paid_orders|visitors|stock_on_hand|price|promotion_active) (?:失败|未执行)：/.test(reason) ||
      /^达到最多 \d+ 次补查或无可继续查询的指标/.test(reason)) {
    return '补查未完成或已达到查询上限，请核对数据源后重新诊断。';
  }
  if (reason === '关键指标冲突或竞争原因证据质量不足，且没有可继续执行的补查查询') {
    return '报告提示关键指标可能冲突，或竞争原因的证据质量不足；请核对同日记录和数据口径。';
  }
  if (reason === '同一日期的指标来源相互冲突，需优先核对该指标' ||
      reason === '当前结论存在反对或冲突证据，需要补查') {
    return '报告提示关键指标可能存在冲突，请核对同日记录及数据口径。';
  }
  if (reason === '低质量的竞争原因证据可能改变排序，需补查') {
    return '报告提示竞争原因的证据质量不足，请核对相关指标。';
  }
  if (reason === '必要指标缺失或日期覆盖不足，且没有可继续执行的补查查询') {
    return '报告提示日期覆盖不足或必要指标缺失，请补齐基线期和异常期的逐日记录。';
  }
  if (reason.startsWith('商品销量降幅未达到异常判断阈值（')) {
    return '报告判断销量降幅未达到异常判断阈值，请先复核异常判定口径。';
  }
  if (report.verification.status === 'contradicted') return '首位候选受到较强反对证据约束，请核对相应记录。';
  return undefined;
}

function describeSales(report: DiagnosisReport & {sensitivity?:ScreenReview}): string {
  const summary = report.salesSummary;
  if (!summary || summary.gap || summary.changeRatio === null ||
      summary.baselineDailyAverage === null || summary.anomalyDailyAverage === null) {
    return gapFromVerdict(report) ?? '报告没有可核对的日均销量变化，请补充两期成交件数。';
  }
  const quantity = (value: number) => value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  const { changeRatio, baselineDailyAverage, anomalyDailyAverage } = summary;
  const direction = changeRatio < 0 ? '下降' : '上升';
  const change = changeRatio === 0 ? '两期持平' : `日均销量${direction} ${report.sensitivity?.displayPercent??(Math.abs(changeRatio)*100).toFixed(1)+'%'}`;
  const threshold = report.verification.reason.startsWith('商品销量降幅未达到异常判断阈值')
    ? '本次未达到异常判定阈值。' : '';
  return `对照期日均 ${quantity(baselineDailyAverage)} 件，异常期日均 ${quantity(anomalyDailyAverage)} 件，${change}。${threshold}`;
}

function readNumber(report:DiagnosisReport, figures:OperatorFigures, message:string):LocalReportAnswer|undefined{
  const q=message.normalize('NFKC');
  const key=/库存|缺货|断货/.test(q)&&/几天|多少天|哪天|哪几天|哪一天|什么时候/.test(q)?'stock':
    !/多少|跌幅|变化|增幅|降幅|涨幅|均值/.test(q)?null:
    /转化|每百访客/.test(q)?'conversion':/访客|流量/.test(q)?'visitors':/价格|售价|涨价|降价/.test(q)?'price':null;
  if(!key)return;
  const {state,citations}=figures[key];
  const selected=new Set(report.context.items.map(item=>item.id));
  const available=references(report.ranking.flatMap(h=>linkedEvidence(report,h))
    .filter(e=>selected.has(e.evidenceId)&&citations.includes(e.evidenceId)));
  const withheld=state==='available'&&(!citations.length||available.length!==citations.length);
  return {mode:'local-report',answer:withheld?'问答预算内的证据未覆盖全部有效日期，请在完整报告中核对该指标。':
    describeFigure(figures,key),referenceIds:withheld?[]:available,suggestions:[...SUGGESTIONS.sales]};
}

/** Answer a bounded set of report questions without model, network, env, or raw-data access. */
export function answerGeneralReport(report: DiagnosisReport & {figures?:OperatorFigures;revision?:Revision;outcome?:BusinessOutcome;sensitivity?:ScreenReview}, message: string): LocalReportAnswer {
  if(/判断.*稳|敏感|大单影响|排除一个|哪几天.*改变|单日影响|复核门槛|差几件|稳健|sensitivity|stability/i.test(message.normalize('NFKC'))){
    const s=report.sensitivity;
    return {mode:'local-report',referenceIds:[],suggestions:[...SUGGESTIONS.sales],
      answer:s?s.headline+'。'+s.detail+s.action+s.margin+s.caveat:'两期有效销量不足或口径不可比，无法复核单日影响。请先核对成交件数。'};
  }
  if(/补查后|补充后|上版|上(?:一)?次(?:诊断|报告|结论)|两版|复核(?:前后|后|结果)|revision|previous report/i.test(message.normalize('NFKC'))){
    const labels:Record<BusinessOutcome,string>={investigate:'有优先排查方向',normal:'未达到异常阈值',
      joint:'多项指标同期下降',incomparable:'销量暂不可比',uncertain:'暂不归因'};
    const r=report.revision;
    let answer='当前为原始诊断，未合并补查数据。请在诊断概览中查看是否已有后续复核。';
    if(r&&report.outcome){
      const changes=r.changes.slice(0,3).map(row=>row.observedDate+' 的'+METRIC_LABELS[row.metric]).join('、');
      const old=labels[r.previous.outcome],now=labels[report.outcome];
      const text=old===now?'前后两版均为“'+old+'”。':'上版为“'+old+'”，本版为“'+now+'”。';
      answer='第 '+r.sequence+' 次补查更新了'+changes+(r.changes.length>3?'等 '+r.changes.length+' 条记录':'')+
        '。'+text+'补充项由操作者提供，来源未经核验。';
    }
    return {mode:'local-report',answer,referenceIds:[],suggestions:[...SUGGESTIONS.overview]};
  }
  const topic = topicOf(message);
  if(topic==='overview'&&report.figures){
    const answer=readNumber(report,report.figures,message);
    if(answer)return answer;
  }
  if (topic === 'sales') {
    return { mode: 'local-report', answer: describeSales(report), referenceIds: [], suggestions: [...SUGGESTIONS.sales] };
  }
  const screening=report.verification.screening;
  if(screening){
    const threshold=(screening.threshold*100).toFixed(1);
    const answer=screening.outcome==='normal'?
      '日均销量降幅未达到本次异常阈值（'+threshold+'%）。仅凭这次波动不能确定具体成因，建议继续观察趋势。':
      '对照期日均销量为零，无法计算相对降幅。请改选有成交且覆盖相近星期的对照期后重试。';
    return {mode:'local-report',answer,referenceIds:[],suggestions:['两期日均销量变化多少？']};
  }
  const supported = report.verification.status === 'supported';
  const leading = report.ranking[0];
  const cause = readableCause(leading?.cause);
  const leadingEvidence = linkedEvidence(report);
  const selectedIds = new Set(report.context.items.map(item => item.id));
  if(report.verification.timing?.outcome==='joint'&&topic!=='counter'){
    const facts=report.ranking.flatMap(row=>linkedEvidence(report,row)).filter(e=>
      e.timing?.outcome==='joint'&&e.polarity==='supports'&&selectedIds.has(e.evidenceId));
    const both=facts.some(e=>e.cause==='traffic_decline')&&facts.some(e=>e.cause==='conversion_decline');
    const answer=both?'有货日的访客量与支付转化同期下降，无法区分唯一主因。请按渠道拆分访客、加购和支付订单，分别核对来源与支付流程。':
      '本次问答预算无法同时引用两项变化的证据，请查看完整报告。';
    return {mode:'local-report',answer,referenceIds:both?references(facts):[],suggestions:[...SUGGESTIONS[topic]]};
  }
  if (topic === 'counter') {
    const negative = report.ranking.flatMap(row => linkedEvidence(report,row))
      .filter(item => item.polarity === 'contradicts');
    const visible = negative.filter(item => selectedIds.has(item.evidenceId)).slice(0, 8);
    const notes: string[] = [];
    if (!negative.length) notes.push('当前报告未列出反对证据。缺少反证也不能证实原因。');
    if (cause && negative.length && !negative.some(e => e.cause === leading.cause)) {
      notes.push('对首位候选“'+cause+'”，报告没有列出直接反对证据。');
    }
    for (const item of visible) {
      notes.push('关于“'+readableCause(item.cause)+'”，'+evidenceSummary(item)+'。');
    }
    if (visible.length < negative.length) notes.push('问答预算内未列全反对证据，请核对完整报告。');
    if (!supported) notes.push('本次未确认异常原因。');
    return {mode:'local-report',answer:notes.join(''),referenceIds:references(visible),suggestions:[...SUGGESTIONS.counter]};
  }
  const evidence = leadingEvidence.filter(item => selectedIds.has(item.evidenceId));
  const supports = evidence.filter(item => item.polarity === 'supports');
  const contradictions = evidence.filter(item => item.polarity === 'contradicts');
  const budgetLimited = evidence.length < leadingEvidence.length;
  if (topic !== 'gaps' && budgetLimited &&
      (!evidence.length || (topic !== 'evidence' && !supports.length))) {
    return {
      mode: 'local-report',
      answer: '本次问答预算内的证据不足以说明首位候选原因。请查看完整报告中的支持和反对记录。',
      referenceIds: [],
      suggestions: [...SUGGESTIONS[topic]],
    };
  }
  const gaps = missingMetricLabels(report);
  const verdictGap = gapFromVerdict(report);
  const gapText = [
    verdictGap,
    gaps.length ? `报告标记待补查或缺失的指标：${gaps.join('、')}。` : undefined,
  ].filter(Boolean).join(' ') || (supported ? '报告未标记明确缺失指标。' :
    '报告未标记明确缺失指标；可复核数据口径、日期覆盖和反对证据。');
  let answer: string;
  const scopeNote = report.verification.orderCheck?.outcome === 'basket_change'
    ? '可比有货日的订单量未明显减少，每单件数下降。请先核对件单量与订单统计口径。'
    : report.verification.orderCheck?.outcome === 'before_gap'
      ? '转化判断仅适用于前段有货日。后续零成交日库存缺失，该日原因仍需核对。' : '';

  switch (topic) {
    case 'cause':
      answer = supported && cause
        ? `报告将“${cause}”列为优先排查的可能原因。排序分数不是因果概率，仍需业务复核。`
        : '当前结论未通过核验，不能确定销量下降的具体原因，也不能将排序首位视为已确认原因。';
      break;
    case 'evidence':
      if (!evidence.length) {
        answer = '报告暂没有可引用的候选证据，无法据此确认原因。';
      } else {
        const supportText = supports.length
          ? `支持记录：${supports.slice(0, 2).map(evidenceSummary).join('；')}。` : '';
        const contradictionText = contradictions.length
          ? `反对或约束记录：${contradictions.slice(0, 1).map(evidenceSummary).join('；')}。` : '';
        answer = `${supportText}${contradictionText}${supported ?
          '这些证据只支持优先排查，不能单独证明因果关系。' :
          '当前核验未通过，这些记录不足以确认原因。'}下方列出相关证据编号。`;
      }
      break;
    case 'advice':
      answer = supported && leading && cause
        ? `建议先${REVIEW_STEPS[leading.cause]}。这属于核查步骤；原因仍需业务复核，不应仅凭排序分数直接调整经营策略。`
        : `当前证据不足以支持经营调整建议。请先补齐或核对诊断数据。${gaps.length ? `优先核对：${gaps.join('、')}。` : (verdictGap ?? '')}`;
      break;
    case 'gaps':
      answer = `${gapText}${supported ? '当前结论仅用于优先排查，补充数据仍有助于业务复核。' : '补查完成前不要将候选原因当作确定结论。'}`;
      break;
    default:
      answer = supported && cause
        ? `报告已通过现有证据核验，建议优先排查“${cause}”。排序分数不是因果概率；可继续查看证据、数据缺口和核查步骤。`
        : `报告尚未形成通过核验的原因结论。${gapText}可继续查看证据和补查方向。`;
  }

  if (scopeNote) answer = scopeNote + (topic === 'gaps' || topic === 'advice' ? '' : answer);
  if(supported&&report.verification.timing?.outcome==='before_offer'&&topic!=='gaps'&&
    supports.some(e=>e.timing?.outcome==='before_offer')){
    answer+='在可比有货日，销量和支付转化先降，之后才出现调价或促销变化。请分段核对。';
  }
  const later = supported && supports.length && report.verification.initialCause === leading?.cause &&
    report.verification.laterCause === 'stockout' && topic !== 'gaps'
    ? report.evidence.find(item => item.caseId === report.diagnosisCase.caseId &&
      item.cause === 'stockout' && item.temporalRole === 'later_contributor' &&
      item.polarity === 'supports' && selectedIds.has(item.evidenceId)) : undefined;
  if (later) {
    answer += '缺货出现在初跌之后，可能进一步拉低销量，建议核对库存与到货记录。';
    evidence.push(later);
  }
  return {
    mode: 'local-report',
    answer: budgetLimited ? `${answer} 本次问答只纳入了部分证据，其余记录见完整报告。` : answer,
    referenceIds: topic === 'gaps' ? [] : references(evidence),
    suggestions: [...SUGGESTIONS[topic]],
  };
}

export function answerFromReport(report:Parameters<typeof answerGeneralReport>[0],message:string):LocalReportAnswer {
  const boundary=boundedRequest(message);
  if(boundary)return boundary;
  const focus=parseFocus(message);
  if(focus&&!report.verification.screening)return focusedAnswer(report,focus,evidenceSummary);
  return answerGeneralReport(report,message);
}
