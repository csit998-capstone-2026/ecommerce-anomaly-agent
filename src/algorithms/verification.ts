import {
  DEFAULT_DIAGNOSTIC_CONTROLS,
  type Cause,
  type DiagnosisCase,
  type DiagnosticControls,
  type Evidence,
  type Metric,
  type Observation,
  type RankedHypothesis,
  type Verification,
} from '../domain/contracts.ts';
import { validateDiagnosisCase, validateObservation } from '../domain/validation.ts';
import { inspectOrders } from './order-accounting.ts';
import { screenFunnel } from './funnel-timeline.ts';
import { dailyDisagreement, hasSufficientPair, hasWindowCoverage, predatesObservedDay, usableSalesMetric } from './daily-observations.ts';

const TOOL_FOR_METRIC: Record<Metric, string> = {
  units_sold: 'get_sku_sales',
  paid_orders: 'get_sku_orders',
  visitors: 'get_sku_traffic',
  stock_on_hand: 'get_sku_inventory',
  price: 'get_sku_price',
  promotion_active: 'get_sku_promotion',
};

const CAUSE_LABEL: Record<Cause, string> = {
  stockout: '缺货',
  traffic_decline: '流量下降',
  conversion_decline: '支付转化下降',
  price_or_promotion_change: '价格或促销变化',
};

const QUERY_COST: Record<Metric, number> = {
  units_sold: 1,
  paid_orders: 1,
  visitors: 1,
  stock_on_hand: 1,
  price: 1.2,
  promotion_active: 1.1,
};

/** Needed for diagnosis; not a claim that the cause has been proven. */
const CAUSE_METRICS: Record<Cause, Metric[]> = {
  stockout: ['stock_on_hand'],
  traffic_decline: ['visitors'],
  conversion_decline: ['paid_orders', 'visitors'],
  price_or_promotion_change: ['price', 'promotion_active'],
};

interface QueryCandidate {
  metric: Metric;
  value: number;
}

export interface VerificationOptions {
  diagnosticControls?: DiagnosticControls;
  /** Service-defined per-query costs, never supplied by an uploaded file. */
  metricCosts?: Partial<Record<Metric,number>>;
  queryOrder?: 'adaptive'|'fixed'|'cheap'|'eligible-fixed';
  /** Minimum relative fall in average daily sales; 0 accepts any positive fall. */
  minSalesDeclineRatio?: number;
  /** Set to false to replay the pre-improvement query policy. */
  useOnsetFollowUp?: boolean;
}

const DEFAULT_MIN_SALES_DECLINE_RATIO = 0.1;
const fixedOrder:Metric[]=['stock_on_hand','paid_orders','promotion_active','price','visitors','units_sold'];

function quote(options:VerificationOptions) {
  if(!['adaptive','fixed','cheap','eligible-fixed'].includes(options.queryOrder??'adaptive')){
    throw Error('Invalid follow-up order');
  }
  const prices={...QUERY_COST};
  for(const [m,value] of Object.entries(options.metricCosts??{})){
    if(!Object.hasOwn(prices,m)||!Number.isFinite(value)||value<.01||value>1_000)
      throw Error('Invalid metric cost');
    prices[m as Metric]=value;
  }
  return prices;
}

function hasPairedConversionWindowCoverage(
  observations: Observation[], start: string, end: string,
): boolean {
  const orderDays = new Set(observations.filter((row) => row.metric === 'paid_orders' &&
    row.status === 'ok' && row.value !== null && row.observedDate >= start &&
    row.observedDate <= end).map((row) => row.observedDate));
  const visitorDays = new Set(observations.filter((row) => row.metric === 'visitors' &&
    row.status === 'ok' && row.value !== null && row.value > 0 &&
    row.observedDate >= start && row.observedDate <= end).map((row) => row.observedDate));
  const pairedDays = [...orderDays].filter((day) => visitorDays.has(day)).length;
  const windowDays = Math.round((Date.parse(`${end}T00:00:00Z`) -
    Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
  return pairedDays >= Math.ceil(windowDays / 2);
}

function hasSufficientConversionPairs(
  diagnosisCase: DiagnosisCase, observations: Observation[],
): boolean {
  return hasPairedConversionWindowCoverage(observations,
    diagnosisCase.baselineWindow.start, diagnosisCase.baselineWindow.end) &&
    hasPairedConversionWindowCoverage(observations,
      diagnosisCase.anomalyWindow.start, diagnosisCase.anomalyWindow.end);
}

function candidateCoverageGaps(
  diagnosisCase: DiagnosisCase, observations: Observation[], cause: Cause, supports: Evidence[],
): Metric[] {
  if (cause === 'stockout') {
    return hasWindowCoverage(observations, 'stock_on_hand',
      diagnosisCase.anomalyWindow.start, diagnosisCase.anomalyWindow.end) ? [] : ['stock_on_hand'];
  }
  if (cause === 'traffic_decline') {
    return hasSufficientPair(diagnosisCase, observations, 'visitors') ? [] : ['visitors'];
  }
  if (cause === 'conversion_decline') {
    const individualGaps = (['paid_orders', 'visitors'] as Metric[])
      .filter((metric) => !hasSufficientPair(diagnosisCase, observations, metric));
    return individualGaps.length || hasSufficientConversionPairs(diagnosisCase, observations)
      ? individualGaps : ['paid_orders', 'visitors'];
  }
  // Require dates for the signal that changed. A fully observed but unchanged
  // promotion cannot make one price observation representative, or vice versa.
  const supportingIds = new Set(supports.flatMap(e => e.observationIds));
  const supportingRows = observations.filter(row => supportingIds.has(row.observationId));
  const relevant = CAUSE_METRICS.price_or_promotion_change.filter(metric =>
    supportingRows.some(row => row.metric === metric));
  if (supports.length) {
    if (!relevant.length) return ['price', 'promotion_active'];
    return relevant.filter(metric => !hasSufficientPair(diagnosisCase, supportingRows, metric));
  }
  return CAUSE_METRICS.price_or_promotion_change.some(metric =>
    hasSufficientPair(diagnosisCase, observations, metric)) ? [] : ['price', 'promotion_active'];
}

function dailyStats(
  observations: Observation[], metric: Metric, start: string, end: string,
) {
  const byDay = new Map<string, number[]>();
  for (const row of observations) {
    if (row.metric !== metric || row.status !== 'ok' || row.value === null ||
        row.observedDate < start || row.observedDate > end) continue;
    const values = byDay.get(row.observedDate) ?? [];
    values.push(row.value);
    byDay.set(row.observedDate, values);
  }
  if (!byDay.size) return { days: 0, average: null };
  const dailyMeans = [...byDay.values()].map((values) =>
    values.reduce((sum, value) => sum + value, 0) / values.length);
  return { days: byDay.size, average: dailyMeans.reduce((sum, value) => sum + value, 0) / dailyMeans.length };
}

export interface SalesSummary {
  baselineDays: number;
  anomalyDays: number;
  baselineDailyAverage: number | null;
  anomalyDailyAverage: number | null;
  /** Signed change from the baseline. Null means the volume comparison is unavailable. */
  changeRatio: number | null;
  gap: NonNullable<Verification['salesGap']> | 'zero_baseline' | null;
}

/** Shared by the verifier and final report. Order counts cannot replace item volume. */
export function summarizeSales(diagnosisCase: DiagnosisCase, observations: Observation[]): SalesSummary {
  const rows = observations.filter(row => row.metric === 'units_sold');
  const fresh = rows.filter(row => !predatesObservedDay(row));
  const { baselineWindow, anomalyWindow } = diagnosisCase;
  const before = dailyStats(fresh, 'units_sold', baselineWindow.start, baselineWindow.end);
  const after = dailyStats(fresh, 'units_sold', anomalyWindow.start, anomalyWindow.end);
  const days = { baselineDays: before.days, anomalyDays: after.days };
  const unavailable = (gap: NonNullable<SalesSummary['gap']>): SalesSummary => ({
    ...days, baselineDailyAverage: null, anomalyDailyAverage: null, changeRatio: null, gap,
  });
  if (!hasSufficientPair(diagnosisCase, rows, 'units_sold')) return unavailable('missing_units');
  if (!hasSufficientPair(diagnosisCase, fresh, 'units_sold') || before.average === null || after.average === null) {
    return unavailable('stale');
  }
  if (conflictingMetrics(fresh).length) return unavailable('conflict');
  if (before.average === 0) return unavailable('zero_baseline');
  return {
    ...days, baselineDailyAverage: before.average, anomalyDailyAverage: after.average,
    changeRatio: (after.average - before.average) / before.average, gap: null,
  };
}

function dropRatio(diagnosisCase: DiagnosisCase, observations: Observation[], metric: Metric): number | null {
  const before = dailyStats(observations, metric,
    diagnosisCase.baselineWindow.start, diagnosisCase.baselineWindow.end).average;
  const after = dailyStats(observations, metric,
    diagnosisCase.anomalyWindow.start, diagnosisCase.anomalyWindow.end).average;
  return before !== null && after !== null && before > 0 ? (before - after) / before : null;
}

function needsUpstreamCheck(
  diagnosisCase: DiagnosisCase, observations: Observation[], top: RankedHypothesis,
  controls?: DiagnosticControls, orderCheck?: Verification['orderCheck'],
): { metric: Metric; reason: string } | undefined {
  if(controls?.adaptive){
    const signal=screenFunnel(diagnosisCase,observations);
    const supplies=new Set(observations.filter(r=>r.metric==='stock_on_hand'&&r.status==='ok'&&r.value!==null)
      .map(r=>r.observedDate));
    if(orderCheck?.outcome!=='before_gap'&&signal.zeroDates.some(day=>!supplies.has(day))){
      return {metric:'stock_on_hand',reason:'有访客但成交归零，需核对当日可售库存，区分断货和支付问题'};
    }
    if(signal.unexplained){
      if(!hasSufficientPair(diagnosisCase,observations,'paid_orders')){
        return {metric:'paid_orders',reason:'访客下降且每位访客对应的成交件数也在下降，需查支付订单区分转化和件单量'};
      }
      if(!hasWindowCoverage(observations,'stock_on_hand',diagnosisCase.anomalyWindow.start,diagnosisCase.anomalyWindow.end)){
        return {metric:'stock_on_hand',reason:'访客和成交效率同时变化，需排查断货日对支付转化的影响'};
      }
    }
  }
  if (top.cause === 'conversion_decline') {
    if (controls?.availability && orderCheck?.outcome !== 'before_gap') {
      const days=(metric:Metric,predicate:(n:number)=>boolean) => new Set(observations.filter(row =>
        row.metric===metric && row.status==='ok' && row.value!==null && predicate(row.value) &&
        row.observedDate>=diagnosisCase.anomalyWindow.start && row.observedDate<=diagnosisCase.anomalyWindow.end)
        .map(row=>row.observedDate));
      const noOrders=days('paid_orders',n=>n===0);
      const noSales=days('units_sold',n=>n===0);
      const knownSupply=days('stock_on_hand',()=>true);
      if ([...days('visitors',n=>n>0)].some(day=>noOrders.has(day)&&noSales.has(day)&&!knownSupply.has(day))) {
        return {metric:'stock_on_hand',reason:'有访客但成交归零，当日库存缺失，无法区分断货与转化问题'};
      }
    }
    if (!hasSufficientPair(diagnosisCase, observations, 'promotion_active')) {
      return { metric: 'promotion_active', reason: '转化率下降可能是促销结束的下游表现' };
    }
    if (!hasSufficientPair(diagnosisCase, observations, 'price')) {
      return { metric: 'price', reason: '转化率下降可能是涨价的下游表现' };
    }
  }
  if (top.cause === 'traffic_decline') {
    const salesMetric = usableSalesMetric(diagnosisCase, observations);
    const salesDrop = salesMetric ? dropRatio(diagnosisCase, observations, salesMetric) : null;
    const visitorDrop = dropRatio(diagnosisCase, observations, 'visitors');
    const inventorySeen = hasWindowCoverage(observations, 'stock_on_hand',
      diagnosisCase.anomalyWindow.start, diagnosisCase.anomalyWindow.end);
    if (!inventorySeen && salesDrop !== null && visitorDrop !== null &&
        salesDrop > visitorDrop + 0.15) {
      return { metric: 'stock_on_hand', reason: '销量跌幅明显大于流量跌幅，需排查缺货是否叠加影响' };
    }
  }
  return undefined;
}

function addCandidate(candidates: Map<Metric, number>, metric: Metric, weight: number): void {
  candidates.set(metric, (candidates.get(metric) ?? 0) + weight);
}

function conflictingMetrics(observations: Observation[]): Metric[] {
  const byDayMetric = new Map<string, { metric: Metric; values: number[] }>();
  for (const row of observations) {
    if (row.status !== 'ok' || row.value === null) continue;
    const key = `${row.metric}:${row.observedDate}`;
    const group = byDayMetric.get(key) ?? { metric: row.metric, values: [] };
    group.values.push(row.value);
    byDayMetric.set(key, group);
  }
  const conflicts = new Set<Metric>();
  for (const { metric, values } of byDayMetric.values()) {
    if (dailyDisagreement(values)) conflicts.add(metric);
  }
  return [...conflicts];
}

function materialLowQualityAlternatives(
  observations: Observation[], evidence: Evidence[], ranking: RankedHypothesis[],
): Metric[] {
  const top = ranking[0];
  const byId = new Map(observations.map((row) => [row.observationId, row]));
  const metrics = new Set<Metric>();
  for (const alternative of ranking.slice(1)) {
    const weakSupport = evidence.filter((item) => item.cause === alternative.cause &&
      item.polarity === 'supports' && item.quality < 0.55);
    // Estimate the score this alternative could reach if the same observations
    // were confirmed by a reliable source. This is a prioritization bound,
    // not an estimated probability of the alternative being true.
    const possibleScore = alternative.score + weakSupport.reduce((sum, item) =>
      sum + item.strength * item.temporalMatch * (1 - item.quality), 0);
    if (possibleScore < top.score - 0.15) continue;
    for (const item of weakSupport) {
      for (const id of item.observationIds) {
        const metric = byId.get(id)?.metric;
        if (metric) metrics.add(metric);
      }
    }
  }
  return [...metrics];
}

function selectNextQuery(
  diagnosisCase: DiagnosisCase,
  observations: Observation[],
  evidence: Evidence[],
  ranking: RankedHypothesis[],
  queriedMetrics: Metric[],
  conflicts: Metric[],
  materialWeakAlternatives: Metric[],
  coverageGaps: Metric[],
  salesMissing: boolean,
  onsetGap: boolean,
  options: VerificationOptions,
  costs: Record<Metric,number>,
  upstreamCheck?: ReturnType<typeof needsUpstreamCheck>,
): QueryCandidate | undefined {
  const candidates = new Map<Metric, number>();
  const eligibleForRecheck = new Set<Metric>([...conflicts, ...materialWeakAlternatives]);
  const top = ranking[0];
  const runner = ranking[1];
  const adaptive=(options.diagnosticControls??DEFAULT_DIAGNOSTIC_CONTROLS).adaptive;

  if (upstreamCheck) addCandidate(candidates, upstreamCheck.metric, 7);
  if(adaptive&&upstreamCheck?.metric==='promotion_active'&&
      !hasSufficientPair(diagnosisCase,observations,'price'))addCandidate(candidates,'price',7);
  // A later constraint leaves the onset unexplained even when the ranking
  // margin is large. Inspect independent upstream factors before conversion,
  // since conversion can itself fall as a result of a changed offer.
  if (onsetGap) {
    for (const metric of ['promotion_active', 'price', 'paid_orders'] as const) {
      if (!queriedMetrics.includes(metric) && !hasSufficientPair(diagnosisCase, observations, metric)) {
        addCandidate(candidates, metric, metric === 'paid_orders' ? 4 : 6);
      }
    }
  }
  for (const metric of conflicts) addCandidate(candidates, metric, 20);
  for (const metric of materialWeakAlternatives) addCandidate(candidates, metric, 12);
  for (const metric of coverageGaps) addCandidate(candidates, metric, 10);

  // First establish that the reported sales decline exists.
  if (salesMissing) {
    if (!hasSufficientPair(diagnosisCase, observations, 'units_sold')) {
      addCandidate(candidates, 'units_sold', 15);
    }
    if (!hasSufficientPair(diagnosisCase, observations, 'paid_orders')) {
      addCandidate(candidates, 'paid_orders', 14);
    }
  }

  for (const metric of top.missingMetrics) addCandidate(candidates, metric, 4.5);
  if (runner && top.score - runner.score < 0.25) {
    for (const metric of runner.missingMetrics) addCandidate(candidates, metric, 1.5);
  }

  const byId = new Map(observations.map((row) => [row.observationId, row]));
  const relevant = evidence.filter((item) => item.cause === top.cause ||
    (runner && top.score - runner.score < 0.25 && item.cause === runner.cause));
  for (const item of relevant) {
    // Requery stale or directly conflicting measurements. A timestamp-only
    // contradiction should not by itself cause the same query to repeat.
    if (item.quality >= 0.55 && !item.explanation.includes('相互冲突')) continue;
    const implicatedMetrics = new Set(item.observationIds.map((id) => byId.get(id)?.metric));
    for (const metric of implicatedMetrics) {
      if (metric) {
        eligibleForRecheck.add(metric);
        addCandidate(candidates, metric, item.explanation.includes('相互冲突') ? 3 : 2);
      }
    }
  }

  // If two plausible causes remain tied, query the input that best separates
  // their requirements, provided it is not already present and reliable.
  if (runner && top.score - runner.score < 0.25) {
    const separating = CAUSE_METRICS[runner.cause].filter((metric) =>
      !CAUSE_METRICS[top.cause].includes(metric));
    for (const metric of separating) {
      if (!hasSufficientPair(diagnosisCase, observations, metric)) addCandidate(candidates, metric, 1.2);
    }
  }

  const queryCounts = new Map<Metric, number>();
  for (const metric of queriedMetrics) queryCounts.set(metric, (queryCounts.get(metric) ?? 0) + 1);
  const active=[...candidates]
    .filter(([metric]) => {
      const count = queryCounts.get(metric) ?? 0;
      return count === 0 || (count === 1 && eligibleForRecheck.has(metric));
    })
    .map(([metric, weight]) => ({ metric, value: weight / (adaptive?costs[metric]:QUERY_COST[metric]) }));
  if(!active.length)return;
  const byValue=(a:QueryCandidate,b:QueryCandidate)=>b.value-a.value||a.metric.localeCompare(b.metric);
  if(!adaptive)return active.sort(byValue)[0];

  // Required rechecks have precedence in every ordering experiment.
  const urgent=active.filter(x=>conflicts.includes(x.metric)||eligibleForRecheck.has(x.metric)||
    salesMissing&&['units_sold','paid_orders'].includes(x.metric));
  if(urgent.length)return urgent.sort(byValue)[0];
  const byPosition=(a:QueryCandidate,b:QueryCandidate)=>fixedOrder.indexOf(a.metric)-fixedOrder.indexOf(b.metric);
  if(options.queryOrder==='eligible-fixed')return active.sort(byPosition)[0];
  if(options.queryOrder==='fixed'||options.queryOrder==='cheap'){
    const available=fixedOrder.filter(m=>!queryCounts.has(m)).map(metric=>({metric,value:1/costs[metric]}));
    return available.sort(options.queryOrder==='fixed'?byPosition:(a,b)=>b.value-a.value||byPosition(a,b))[0];
  }
  if(upstreamCheck&&['paid_orders','stock_on_hand'].includes(upstreamCheck.metric)){
    const direct=active.find(x=>x.metric===upstreamCheck.metric);
    if(direct)return direct;
  }
  return active.sort(byValue)[0];
}

/**
 * Verify the leading ranked explanation and suggest at most one next read-only
 * query. The caller must pass the suggestion through its tool permission gate.
 * `queriedMetrics` records successful query executions, including repeated
 * metrics. Conflicting or low-quality measurements can be queried once more;
 * all other measurements are queried at most once.
 */
export function verifyConclusion(
  diagnosisCase: DiagnosisCase,
  observations: Observation[],
  evidence: Evidence[],
  ranking: RankedHypothesis[],
  queriedMetrics: Metric[] = [],
  options: VerificationOptions = {},
): Verification {
  const minSalesDeclineRatio = options.minSalesDeclineRatio ?? DEFAULT_MIN_SALES_DECLINE_RATIO;
  const prices=quote(options);
  if (!Number.isFinite(minSalesDeclineRatio) || minSalesDeclineRatio < 0 || minSalesDeclineRatio > 1) {
    throw new RangeError('minSalesDeclineRatio must be a finite number between 0 and 1');
  }
  validateDiagnosisCase(diagnosisCase);
  for (const row of observations) validateObservation(diagnosisCase, row);
  if (!ranking.length) {
    return { caseId: diagnosisCase.caseId, status: 'insufficient', reason: '没有可核验的候选原因' };
  }
  if (ranking.some((item) => item.caseId !== diagnosisCase.caseId) ||
      evidence.some((item) => item.caseId !== diagnosisCase.caseId)) {
    throw new Error('Ranking or evidence caseId does not match diagnosis');
  }
  const observationIds = new Set(observations.map((row) => row.observationId));
  if (evidence.some((item) => item.observationIds.some((id) => !observationIds.has(id)))) {
    throw new Error('Evidence references an unknown observation');
  }
  const byEvidenceId = new Map(evidence.map((item) => [item.evidenceId, item]));
  if (byEvidenceId.size !== evidence.length) throw new Error('Duplicate evidenceId');
  for (const item of ranking) {
    const references: Array<[string, Evidence['polarity']]> = [
      ...item.supportEvidenceIds.map((id): [string, Evidence['polarity']] => [id, 'supports']),
      ...item.contradictionEvidenceIds.map((id): [string, Evidence['polarity']] => [id, 'contradicts']),
    ];
    if (new Set(references.map(([id]) => id)).size !== references.length ||
        references.some(([id, polarity]) => {
          const linked = byEvidenceId.get(id);
          return !linked || linked.cause !== item.cause || linked.polarity !== polarity;
        })) {
      throw new Error('Ranking references invalid evidence');
    }
  }
  const top = ranking[0];
  const runner = ranking[1];
  const supports = top.supportEvidenceIds.map((id) => byEvidenceId.get(id)).filter((item): item is Evidence => !!item);
  const contradicts = top.contradictionEvidenceIds.map((id) => byEvidenceId.get(id)).filter((item): item is Evidence => !!item);
  const supportWeight = supports.reduce((sum, item) => sum +
    item.strength * item.quality * item.temporalMatch, 0);
  const contradictionWeight = contradicts.reduce((sum, item) => sum + item.strength * item.quality, 0);
  const bestQuality = Math.max(0, ...supports.map((item) => item.quality));
  const salesMetric = usableSalesMetric(diagnosisCase, observations);
  if (salesMetric === 'paid_orders') {
    const reason = '目前仅有支付订单数可供比较，商品成交件数的日期覆盖不足，无法核验销量下降';
    if (queriedMetrics.includes('units_sold')) {
      return { caseId: diagnosisCase.caseId, status: 'insufficient', reason, salesGap: 'missing_units' };
    }
    return { caseId: diagnosisCase.caseId, status: 'needs_data', reason, salesGap: 'missing_units',
      nextQuery: { toolName: TOOL_FOR_METRIC.units_sold, metric: 'units_sold' } };
  }
  const sales = summarizeSales(diagnosisCase, observations);
  if (salesMetric) {
    // Keep every input in the report. Only measurements available on or after
    // their observed day may establish or rule out the sales decline.
    observations = observations.filter(row => row.metric !== salesMetric || !predatesObservedDay(row));
    const salesGap = sales.gap;
    if (salesGap === 'stale' || salesGap === 'conflict') {
      const reason = salesGap === 'stale' ? '销量记录过期，两个时间窗缺少足够有效日期' : '同日销量来源相互冲突，无法判断销量降幅';
      if (queriedMetrics.filter(metric => metric === salesMetric).length >= 2) {
        return { caseId: diagnosisCase.caseId, status: 'insufficient', salesGap, reason: `${reason}，复查后仍缺少可靠的销量依据` };
      }
      return { caseId: diagnosisCase.caseId, status: 'needs_data', reason, salesGap,
        nextQuery: { toolName: TOOL_FOR_METRIC[salesMetric], metric: salesMetric } };
    }
  }
  const salesMissing = sales.changeRatio === null;
  if (sales.changeRatio !== null && (sales.changeRatio >= 0 || -sales.changeRatio < minSalesDeclineRatio)) {
    return { caseId: diagnosisCase.caseId, status: 'insufficient',
      screening:{outcome:'normal',threshold:minSalesDeclineRatio},
      reason: `商品销量降幅未达到异常判断阈值（${(minSalesDeclineRatio * 100).toFixed(1)}%），无法核验异常原因` };
  }
  if(sales.gap==='zero_baseline'&&(options.diagnosticControls??DEFAULT_DIAGNOSTIC_CONTROLS).adaptive){
    return {caseId:diagnosisCase.caseId,status:'insufficient',screening:{outcome:'zero_baseline',threshold:minSalesDeclineRatio},
      reason:'对照期日均销量为零，无法计算相对降幅。请改选有成交且可比的对照期'};
  }

  // Stale clues may cause a recheck, never count them as observed days.
  const materialWeakAlternatives = materialLowQualityAlternatives(observations, evidence, ranking);
  const fresh = observations.filter(row => !predatesObservedDay(row));
  const conflicts = conflictingMetrics(fresh);
  const coverageGaps = candidateCoverageGaps(diagnosisCase, fresh, top.cause, supports);
  const joint=evidence.filter(e=>e.timing?.outcome==='joint'&&e.polarity==='supports'&&e.quality>=.55);
  if(!salesMissing&&!conflicts.length&&!materialWeakAlternatives.length&&!coverageGaps.length&&
      joint.some(x=>x.cause==='traffic_decline')&&joint.some(x=>x.cause==='conversion_decline')&&
      hasSufficientPair(diagnosisCase,fresh,'visitors')&&hasSufficientPair(diagnosisCase,fresh,'paid_orders')){
    return {caseId:diagnosisCase.caseId,status:'insufficient',timing:joint[0]!.timing,
      reason:'可比有货日的访客量与支付转化同期下降。两项变化都有依据，现有数据无法区分唯一主因'};
  }
  const onsetGap = options.useOnsetFollowUp !== false && top.cause === 'stockout' &&
    contradicts.some(item => item.temporalRole === 'after_onset');
  const controls = options.diagnosticControls ?? DEFAULT_DIAGNOSTIC_CONTROLS;
  if(controls.timeline&&!salesMissing&&!conflicts.length&&!coverageGaps.length&&supports.length&&
    (top.cause==='price_or_promotion_change'||top.cause==='stockout')&&
    supports.every(e=>e.temporalRole==='uncertain'&&e.salesDropDay)){
    const day=supports[0]!.salesDropDay!;
    const metric=top.cause==='stockout'?'可售库存':'价格和促销';
    return {caseId:diagnosisCase.caseId,status:'insufficient',timingGap:{day,cause:top.cause},
      reason:'销量起跌日（'+day+'）缺少可核对的'+metric+'记录，不能用之后的变化解释最初下跌'};
  }
  const orderCheck = controls.accounting && !conflicts.length && top.cause === 'conversion_decline'
    ? inspectOrders(diagnosisCase, fresh) : undefined;
  const upstreamCheck = needsUpstreamCheck(diagnosisCase, fresh, top, controls, orderCheck);
  const next = selectNextQuery(diagnosisCase, observations, evidence, ranking, queriedMetrics,
    conflicts, materialWeakAlternatives, coverageGaps, salesMissing, onsetGap, options, prices, upstreamCheck);
  const unresolved = onsetGap || salesMissing || top.missingMetrics.length > 0 || bestQuality < 0.55 ||
    contradictionWeight >= 0.3 || upstreamCheck !== undefined || conflicts.length > 0 ||
    materialWeakAlternatives.length > 0 || coverageGaps.length > 0 ||
    (runner && top.score - runner.score < 0.15);
  if (unresolved && next) {
    return {
      caseId: diagnosisCase.caseId,
      status: 'needs_data',
      ...(!salesMetric ? { salesGap: 'missing_units' as const } : {}),
      reason: sales.gap === 'zero_baseline' ? '对照期日均销量为零，无法计算相对变化' :
        salesMissing ? '缺少可核对的销量基线与异常期数据' :
        conflicts.length ? '同一日期的指标来源相互冲突，需优先核对该指标' :
        materialWeakAlternatives.length ? '低质量的竞争原因证据可能改变排序，需补查' :
        upstreamCheck ? upstreamCheck.reason :
        onsetGap ? '缺货晚于首次销量下降，需核对初跌时的价格、促销或转化变化' :
        contradictionWeight >= 0.3 ? '当前结论存在反对或冲突证据，需要补查' :
        '候选原因所需证据缺失、过期或难以区分，需要补查',
      nextQuery: { toolName: TOOL_FOR_METRIC[next.metric], metric: next.metric },
    };
  }

  if (salesMissing || top.missingMetrics.length > 0 || coverageGaps.length > 0) {
    return { caseId: diagnosisCase.caseId, status: 'insufficient',
      ...(!salesMetric ? { salesGap: 'missing_units' as const } : {}),
      reason: sales.gap === 'zero_baseline' ? '对照期日均销量为零，无法计算相对变化' :
        '必要指标缺失或日期覆盖不足，且没有可继续执行的补查查询' };
  }
  if (conflicts.length || materialWeakAlternatives.length) {
    return { caseId: diagnosisCase.caseId, status: 'insufficient',
      reason: '关键指标冲突或竞争原因证据质量不足，且没有可继续执行的补查查询' };
  }
  if (upstreamCheck) {
    return { caseId: diagnosisCase.caseId, status: 'insufficient',
      reason: `${upstreamCheck.reason}，但相关数据未取得，暂不能将当前候选作为单一原因` };
  }
  if (onsetGap) {
    return {caseId: diagnosisCase.caseId, status: 'insufficient',
      reason: '缺货晚于首次销量下降，现有证据不足以解释最初的下跌'};
  }
  if (orderCheck?.outcome === 'basket_change') {
    return {caseId:diagnosisCase.caseId, status:'insufficient', orderCheck,
      reason:'在可比有货日，支付订单量未明显减少，每单件数下降。仅凭转化率下降无法解释销量损失'};
  }
  if (contradictionWeight >= 0.3 && contradictionWeight >= supportWeight * 0.75) {
    return { caseId: diagnosisCase.caseId, status: 'contradicted',
      reason: '候选原因受到较强反对证据约束，不能作为已核验结论' };
  }
  if (supportWeight >= 0.35 && bestQuality >= 0.55 && contradictionWeight < 0.3 &&
      (!runner || top.score - runner.score >= 0.15)) {
    const laterStockout = ranking.find((item) => item.cause === 'stockout' && item.cause !== top.cause);
    // The whole-period score penalizes a late shortage for not explaining the onset.
    // An observed sell-out at zero sales after a stocked day is a separate, local question.
    const constrainedDay=(day:string|undefined)=>{
      if(!day||!controls.adaptive)return false;
      const prev=new Date(Date.parse(day)-86_400_000).toISOString().slice(0,10);
      const observed=(date:string,metric:Metric,zero:boolean)=>fresh.some(row=>row.observedDate===date&&
        row.metric===metric&&row.status==='ok'&&row.value!==null&&(zero?row.value===0:row.value>0));
      return observed(prev,'stock_on_hand',false)&&observed(prev,'units_sold',false)&&
        observed(day,'stock_on_hand',true)&&observed(day,'units_sold',true)&&observed(day,'visitors',false);
    };
    const laterContribution = laterStockout &&
      hasWindowCoverage(fresh, 'stock_on_hand', diagnosisCase.anomalyWindow.start, diagnosisCase.anomalyWindow.end) &&
      evidence.some(item => item.cause === 'stockout' && item.polarity === 'supports' &&
        item.quality >= 0.55 && item.temporalRole === 'later_contributor' &&
        (laterStockout.score>0.25||constrainedDay(item.eventDay))&&
        supports.some(primary => primary.quality >= 0.55 && primary.eventDay && item.salesDropDay &&
          primary.eventDay <= item.salesDropDay));
    if (orderCheck?.outcome === 'before_gap') {
      return {caseId:diagnosisCase.caseId,status:'supported',orderCheck,
        reason:'前段连续有货日的支付转化、订单与销量均已下降。后续零成交日库存缺失，该日原因无法判断'};
    }
    const earlier=supports.find(s=>s.timing?.outcome==='before_offer')?.timing;
    return { caseId: diagnosisCase.caseId, status: 'supported',
      ...(earlier?{timing:earlier}:{}),
      ...(laterContribution ? { initialCause: top.cause, laterCause: 'stockout' as const } : {}),
      reason: earlier ? '支付转化与销量在连续有货日已下降，之后才出现调价或促销变化。优先排查前段转化，后续影响仍待核对' : laterContribution
        ? `现有证据支持${CAUSE_LABEL[top.cause]}为初始可能原因，缺货可能是后续加重因素；排序分数不是因果概率`
        : `现有证据支持将${CAUSE_LABEL[top.cause]}列为优先排查的可能原因；排序分数不是因果概率` };
  }
  return { caseId: diagnosisCase.caseId, status: 'insufficient',
    reason: '现有证据不足以区分候选原因，不能确定异常原因' };
}
