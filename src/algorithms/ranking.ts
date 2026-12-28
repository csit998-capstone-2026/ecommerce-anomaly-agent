import {
  DEFAULT_DIAGNOSTIC_CONTROLS,
  type Cause,
  type DateWindow,
  type DiagnosticControls,
  type DiagnosisCase,
  type Evidence,
  type Metric,
  type Observation,
  type RankedHypothesis,
} from '../domain/contracts.ts';
import { validateDiagnosisCase, validateObservation } from '../domain/validation.ts';
import { dailyDisagreement, predatesObservedDay, usableSalesMetric } from './daily-observations.ts';
import {equalDayPrice,priceRise} from './price-threshold.ts';
import { add,average,comparePercent,divide,printed,quantity,reading,type Quantity } from './count-ratios.ts';
import { inspectFunnel } from './funnel-timeline.ts';

/** Scores order hypotheses; they are neither probabilities nor proof of causation. */
export interface RankingResult {
  evidence: Evidence[];
  ranking: RankedHypothesis[];
}

/** Optional ablations for a reproducible comparison; all mechanisms are on by default. */
export interface RankingOptions {
  diagnosticControls?: DiagnosticControls;
  useTemporal?: boolean;
  useQuality?: boolean;
  useCounterEvidence?: boolean;
}

interface Series {
  mean: number | null;
  quality: number;
  observationIds: string[];
  byDate: Map<string, number>;
  rawByDate: Map<string, number[]>;
  idsByDate: Map<string, string[]>;
}

interface CountSeries extends Series {
  daily: Map<string,Quantity>;
  level?: Quantity;
}

interface PairedRateSeries {
  mean: number | null;
  level?: Quantity;
  quality: number;
  observationIds: string[];
  byDate: Map<string,Quantity>;
}

const CAUSES: Cause[] = [
  'stockout',
  'traffic_decline',
  'conversion_decline',
  'price_or_promotion_change',
];

const DAY_MS = 86_400_000;
const clamp = (value: number): number => Math.max(0, Math.min(1, value));
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00.000Z`);
const windowLength = (window: DateWindow): number =>
  Math.round((dayNumber(window.end) - dayNumber(window.start)) / DAY_MS) + 1;
const inWindow = (day: string, window: DateWindow): boolean =>
  day >= window.start && day <= window.end;

function freshness(observation: Observation): number {
  if (observation.status !== 'ok' || !observation.sourceUpdatedAt) return 0;
  const updatedAt = Date.parse(observation.sourceUpdatedAt);
  const fetchedAt = Date.parse(observation.fetchedAt);
  const observedDay = dayNumber(observation.observedDate);
  if (updatedAt > fetchedAt) return 0.3;
  // Completed historical daily data does not become stale just because it is
  // read later. A source snapshot older than its observed day is unreliable.
  if (updatedAt < observedDay) return 0.25;
  return updatedAt < observedDay + DAY_MS * 0.75 ? 0.7 : 1;
}

function series(observations: Observation[], metric: Metric, window: DateWindow): Series {
  const raw = observations.filter((row) =>
    row.metric === metric && inWindow(row.observedDate, window) && row.status === 'ok' && row.value !== null);
  // Never mix invalid snapshots into a valid window. If the whole window
  // predates the observation, retain a low-quality clue for the recheck
  // policy only. Verification requires coverage from fresh rows.
  const current = raw.filter(row => !predatesObservedDay(row));
  const rows = current.length ? current : raw;
  const rawByDate = new Map<string, number[]>();
  const idsByDate = new Map<string, string[]>();
  for (const row of rows) {
    const values = rawByDate.get(row.observedDate) ?? [];
    values.push(row.value as number);
    rawByDate.set(row.observedDate, values);
    const ids = idsByDate.get(row.observedDate) ?? [];
    ids.push(row.observationId);
    idsByDate.set(row.observedDate, ids);
  }
  const byDate = new Map<string, number>();
  let consistency = 1;
  for (const [day, values] of rawByDate) {
    const average = values.reduce((sum, value) => sum + value, 0) / values.length;
    byDate.set(day, average);
    if (dailyDisagreement(values)) {
      consistency = Math.min(consistency, 0.45);
    }
  }
  const daily = [...byDate.values()];
  const averageFreshness = rows.length
    ? rows.reduce((sum, row) => sum + freshness(row), 0) / rows.length
    : 0;
  const coverage = byDate.size / windowLength(window);
  return {
    mean: daily.length ? daily.reduce((sum, value) => sum + value, 0) / daily.length : null,
    quality: clamp(averageFreshness * (0.5 + coverage * 0.5) * consistency),
    observationIds: rows.map((row) => row.observationId),
    byDate,
    rawByDate,
    idsByDate,
  };
}

/** Preserve equal day weighting after all freshness and source checks. */
function counts(series:Series):CountSeries{
  const daily=new Map<string,Quantity>();
  for(const [date,values] of series.rawByDate)daily.set(date,reading(values));
  const level=average(daily.values());
  return {...series,daily,level,mean:level?printed(level):null};
}

/** Only same-day paid orders and positive visitor counts define a conversion rate. */
function pairedConversion(orders: CountSeries, visitors: CountSeries, window: DateWindow): PairedRateSeries {
  const byDate = new Map<string, Quantity>();
  const observationIds: string[] = [];
  let totalOrders = quantity(0);
  let totalVisitors = quantity(0);
  for (const [day, orderCount] of orders.daily) {
    const visitorCount = visitors.daily.get(day);
    if (!visitorCount?.n) continue;
    byDate.set(day, divide(orderCount,visitorCount));
    totalOrders = add(totalOrders,orderCount);
    totalVisitors = add(totalVisitors,visitorCount);
    observationIds.push(...(orders.idsByDate.get(day) ?? []), ...(visitors.idsByDate.get(day) ?? []));
  }
  const pairedCoverage = byDate.size / windowLength(window);
  const level=totalVisitors.n?divide(totalOrders,totalVisitors):undefined;
  return {
    level,mean:level?printed(level):null,
    quality: clamp(Math.min(orders.quality, visitors.quality) * (0.5 + pairedCoverage * 0.5)),
    observationIds: [...new Set(observationIds)],
    byDate,
  };
}

function decline(baseline: number | null, current: number | null): number | null {
  if (baseline === null || current === null || baseline <= 0) return null;
  return clamp((baseline - current) / baseline);
}

function firstDay<T>(values: Map<string, T>, predicate: (value: T) => boolean): string | undefined {
  return [...values].sort(([a], [b]) => a.localeCompare(b)).find(([, value]) => predicate(value))?.[0];
}

function temporalMatch(eventDay: string | undefined, salesDropDay: string | undefined): number {
  if (!eventDay || !salesDropDay) return 0.6;
  return eventDay <= salesDropDay ? 1 : 0.2;
}

/** Require a change against both the period and the normal weekday when known. */
function firstDecline(current: CountSeries, baseline: CountSeries, percent: number, weekly: boolean) {
  const anchor=baseline.level;
  if(!anchor?.n)return;
  const weekday = (key:string) => new Date(dayNumber(key)).getUTCDay();
  const buckets=Array.from({length:7},()=>[] as Quantity[]);
  if(weekly)for(const [day,value] of baseline.daily)buckets[weekday(day)]!.push(value);
  const byWeekday=buckets.map(average);
  for(const [date,value] of [...current.daily].sort(([a],[b])=>a.localeCompare(b))){
    const ref=byWeekday[weekday(date)];
    if(comparePercent(value,anchor,percent)<0&&(!ref||comparePercent(value,ref,percent)<0))return date;
  }
}

/** Separate an early, in-stock change in conversion from later forced zeros. */
function preStockoutRate(
  onset: string | undefined, stock: Series, orders: CountSeries, visitors: CountSeries,
  baseline: PairedRateSeries, sales: Series,
): PairedRateSeries | undefined {
  if (!onset || !baseline.level?.n) return;
  const soldOut = firstDay(stock.byDate, x => x === 0);
  if (!soldOut || dayNumber(soldOut) - dayNumber(onset) < DAY_MS * 2) return;
  const byDate = new Map<string, Quantity>();
  const observationIds = [...(stock.idsByDate.get(soldOut) ?? [])];
  let paid=quantity(0),visited=quantity(0);
  for (let ms=dayNumber(onset); ms<dayNumber(soldOut); ms+=DAY_MS) {
    const day = new Date(ms).toISOString().slice(0,10);
    const count=orders.daily.get(day);
    const dailyTraffic=visitors.daily.get(day);
    if(!count||!dailyTraffic?.n||!sales.byDate.has(day)||!stock.byDate.get(day))return;
    const rate=divide(count,dailyTraffic);
    if(comparePercent(rate,baseline.level,90)>=0)return;
    byDate.set(day,rate);
    paid=add(paid,count);
    visited=add(visited,dailyTraffic);
    for(const metric of [orders,visitors,stock]) observationIds.push(...(metric.idsByDate.get(day)??[]));
  }
  const level=divide(paid,visited);
  return {level,mean:printed(level),byDate,quality:Math.min(orders.quality,visitors.quality,stock.quality),
    observationIds};
}

function furtherSalesDrop(eventDay: string, sales: Series): number {
  // A trough reached only after availability recovers cannot establish a
  // concurrent loss. Never bridge a missing day in this two-day comparison.
  const priorDay = new Date(dayNumber(eventDay) - DAY_MS).toISOString().slice(0, 10);
  const before = sales.byDate.get(priorDay);
  const atEvent = sales.byDate.get(eventDay);
  if (before === undefined || before <= 0 || atEvent === undefined) return 0;
  return clamp((before - atEvent) / before / 0.5);
}

function mergeIds(...sources: Series[]): string[] {
  return [...new Set(sources.flatMap((source) => source.observationIds))];
}

function distinctMetrics(metrics: Metric[]): Metric[] {
  return [...new Set(metrics)];
}

/**
 * Rank plausible explanations of a sales decline from time-aligned observations.
 * A missing measurement never becomes a measured zero. Every contribution can be
 * traced to observation IDs through the returned Evidence records.
 */
export function rankCauses(
  diagnosisCase: DiagnosisCase, observations: Observation[], options: RankingOptions = {},
): RankingResult {
  validateDiagnosisCase(diagnosisCase);
  const seenIds = new Set<string>();
  for (const observation of observations) {
    validateObservation(diagnosisCase, observation);
    if (seenIds.has(observation.observationId)) throw new Error('Duplicate observationId');
    seenIds.add(observation.observationId);
  }

  const before = (metric: Metric) => series(observations, metric, diagnosisCase.baselineWindow);
  const during = (metric: Metric) => series(observations, metric, diagnosisCase.anomalyWindow);
  const baselineOrders = counts(before('paid_orders'));
  const anomalyOrders = counts(during('paid_orders'));
  const salesRows = observations.filter(row => (row.metric === 'units_sold' || row.metric === 'paid_orders') &&
    !predatesObservedDay(row));
  const salesMetric = usableSalesMetric(diagnosisCase, observations) ?? 'units_sold';
  const referenceLabel = salesMetric === 'paid_orders' ? '支付订单数' : '销量';
  const baselineSales = counts(series(salesRows, salesMetric, diagnosisCase.baselineWindow));
  const anomalySales = counts(series(salesRows, salesMetric, diagnosisCase.anomalyWindow));
  const baselineVisitors = counts(before('visitors'));
  const anomalyVisitors = counts(during('visitors'));
  const baselineConversion = pairedConversion(baselineOrders, baselineVisitors, diagnosisCase.baselineWindow);
  const wholeConversion = pairedConversion(anomalyOrders, anomalyVisitors, diagnosisCase.anomalyWindow);
  const baselineStock = before('stock_on_hand');
  const anomalyStock = during('stock_on_hand');
  const baselinePrice = before('price');
  const anomalyPrice = during('price');
  const baselinePromotion = before('promotion_active');
  const anomalyPromotion = during('promotion_active');

  const salesDrop = baselineSales.level&&anomalySales.level&&comparePercent(anomalySales.level,baselineSales.level,100)<0;
  const controls = options.diagnosticControls ?? DEFAULT_DIAGNOSTIC_CONTROLS;
  const weekly = controls.weekday && options.useTemporal !== false;
  const salesDropDay = firstDecline(anomalySales,baselineSales,85,weekly);
  const priorConversion = controls.phase && options.useTemporal !== false
    ? preStockoutRate(salesDropDay,anomalyStock,anomalyOrders,anomalyVisitors,baselineConversion,anomalySales)
    : undefined;
  const anomalyConversion = priorConversion ?? wholeConversion;
  // Reproducing the onset requires the reference mean and the observations
  // through the first day below it, including earlier days without a drop.
  const onsetIds = salesDropDay ? [...baselineSales.observationIds,
    ...[...anomalySales.idsByDate].filter(([date]) => date <= salesDropDay).flatMap(([, ids]) => ids),
  ] : [];
  const evidence: Evidence[] = [];
  // An event first *observed* after the fall may have started during a gap.
  // Only assign late timing if the signal was observed at the fall as well.
  const dated = (day: string | undefined, source: Series | PairedRateSeries) =>
    day && salesDropDay && day > salesDropDay && !source.byDate.has(salesDropDay) ? undefined : day;
  const add = (
    cause: Cause,
    polarity: Evidence['polarity'],
    strength: number,
    quality: number,
    when: string | undefined,
    ids: string[],
    explanation: string,
    explicitTemporalMatch?: number,
    temporalRole?: Evidence['temporalRole'],
  ): void => {
    if (polarity === 'contradicts' && options.useCounterEvidence === false) return;
    const timingGap=controls.timeline&&options.useTemporal!==false&&polarity==='supports'&&
      salesDropDay&&!when&&(cause==='stockout'||cause==='price_or_promotion_change');
    evidence.push({
      evidenceId: `ev-${cause}-${evidence.length + 1}`,
      caseId: diagnosisCase.caseId,
      cause,
      observationIds: [...new Set(timingGap?[...ids,...onsetIds]:ids)],
      polarity,
      strength: clamp(strength),
      quality: options.useQuality === false ? 1 : clamp(quality),
      temporalMatch: options.useTemporal === false ? 1 :
        polarity === 'supports' ? explicitTemporalMatch ?? temporalMatch(when, salesDropDay) : 1,
      ...(when && options.useTemporal !== false ? { eventDay: when, salesDropDay, temporalRole } : {}),
      ...(timingGap?{salesDropDay,temporalRole:'uncertain' as const}:{}),
      explanation,
    });
  };

  // Stock availability is an immediate constraint on realized sales.
  if (anomalyStock.mean !== null) {
    const zeroDays = [...anomalyStock.rawByDate].filter(([, values]) => values.some((value) => value === 0));
    const positiveDays = [...anomalyStock.rawByDate].filter(([, values]) => values.every((value) => value > 0));
    if (zeroDays.length) {
      const firstZero = dated(zeroDays.map(([day]) => day).sort()[0], anomalyStock);
      add('stockout', 'supports', Math.min(1, zeroDays.length / Math.max(1, anomalyStock.byDate.size) * 2),
        anomalyStock.quality, firstZero, anomalyStock.observationIds, '异常期存在库存为零的记录');
      if (options.useTemporal !== false && salesDropDay && firstZero && firstZero > salesDropDay) {
        add('stockout', 'contradicts', 0.8, anomalyStock.quality, firstZero,
          [...anomalyStock.observationIds, ...onsetIds], `缺货记录晚于${referenceLabel}开始下降`, undefined, 'after_onset');
        const additionalDrop = furtherSalesDrop(firstZero, anomalySales);
        if (additionalDrop > 0.2) {
          add('stockout', 'supports', additionalDrop,
            Math.min(anomalyStock.quality, anomalySales.quality), firstZero,
            mergeIds(anomalyStock, baselineSales, anomalySales),
            `缺货发生在初次${referenceLabel}下降之后，但与随后进一步下跌相符，可能是后续加重因素`, 1, 'later_contributor');
        }
      }
      if ([...anomalyStock.rawByDate.values()].some((values) => values.includes(0) && values.some((value) => value > 0))) {
        add('stockout', 'contradicts', 0.9, anomalyStock.quality, firstZero,
          anomalyStock.observationIds, '同日库存来源相互冲突');
      }
    } else if (positiveDays.length) {
      add('stockout', 'contradicts', 0.8, anomalyStock.quality, undefined,
        anomalyStock.observationIds, '已查询的异常期库存均大于零');
    }
    if (baselineStock.mean !== null && baselineStock.mean === 0) {
      add('stockout', 'contradicts', 0.45, Math.min(baselineStock.quality, anomalyStock.quality),
        undefined, mergeIds(baselineStock, anomalyStock), `基线期也处于缺货状态，单独解释新增${referenceLabel}下降的力度较弱`);
    }
  }

  // Compare visitor volumes; a stable or rising visitor count is counterevidence.
  const trafficDrop = decline(baselineVisitors.mean, anomalyVisitors.mean);
  if (trafficDrop !== null) {
    const trafficQuality = Math.min(baselineVisitors.quality, anomalyVisitors.quality);
    const trafficIds = mergeIds(baselineVisitors, anomalyVisitors);
    if (comparePercent(anomalyVisitors.level!,baselineVisitors.level!,90)<=0) {
      const firstTrafficDrop = dated(firstDecline(anomalyVisitors,baselineVisitors,90,weekly), anomalyVisitors);
      add('traffic_decline', 'supports', Math.min(1, trafficDrop / 0.4), trafficQuality,
        firstTrafficDrop, trafficIds, '异常期访客数较基线期下降');
      if (options.useTemporal !== false && salesDropDay && firstTrafficDrop && firstTrafficDrop > salesDropDay) {
        add('traffic_decline', 'contradicts', 0.7, trafficQuality, firstTrafficDrop,
          [...trafficIds, ...onsetIds], `流量下降晚于${referenceLabel}开始下降`);
      }
    } else {
      add('traffic_decline', 'contradicts', 0.8, trafficQuality, undefined,
        trafficIds, '访客数未明显下降');
    }
  }

  // Conversion uses matched dates only; missing days are not aligned by taking
  // independent orders and visitors means from different sets of dates.
  if (baselineConversion.mean !== null && anomalyConversion.mean !== null) {
    const conversionDrop = decline(baselineConversion.mean, anomalyConversion.mean);
    if (conversionDrop !== null) {
      const quality = Math.min(baselineConversion.quality, anomalyConversion.quality);
      const ids = [...new Set([...baselineConversion.observationIds, ...anomalyConversion.observationIds,
        ...(priorConversion ? onsetIds : [])])];
      if (comparePercent(anomalyConversion.level!,baselineConversion.level!,90)<=0) {
        const firstRateDrop = dated(firstDay(anomalyConversion.byDate,
          (value) => comparePercent(value,baselineConversion.level!,90)<0), anomalyConversion);
        add('conversion_decline', 'supports', Math.min(1, conversionDrop / 0.4), quality,
          firstRateDrop, ids, priorConversion ? '缺货前连续有货日的支付转化率已经下降' : '支付订单数与访客数之比下降');
        if (options.useTemporal !== false && salesDropDay && firstRateDrop && firstRateDrop > salesDropDay) {
          add('conversion_decline', 'contradicts', 0.7, quality, firstRateDrop,
            [...ids, ...onsetIds], `转化率下降晚于${referenceLabel}开始下降`);
        }
      } else {
        add('conversion_decline', 'contradicts', 0.8, quality, undefined,
          ids, '支付转化率未明显下降');
      }
    }
  }

  // Price rise and promotion ending are separate observations for one candidate.
  let priceOrPromoAvailable = false;
  let priceChanged = false;
  let promoChanged = false;
  const priceBase=equalDayPrice(baselinePrice.rawByDate.values());
  const priceStrength=priceRise(priceBase,equalDayPrice(anomalyPrice.rawByDate.values()));
  if (priceStrength!==undefined) {
    priceOrPromoAvailable = true;
    const quality = Math.min(baselinePrice.quality, anomalyPrice.quality);
    const ids = mergeIds(baselinePrice, anomalyPrice);
    if (priceStrength>0) {
      priceChanged = true;
      const first=[...anomalyPrice.rawByDate.keys()].sort().find(date=>
        priceRise(priceBase,equalDayPrice([anomalyPrice.rawByDate.get(date)!])));
      const day=dated(first,anomalyPrice);
      add('price_or_promotion_change', 'supports', priceStrength, quality,
        day, ids, '异常期商品价格上涨');
      if (options.useTemporal !== false && salesDropDay && day && day > salesDropDay) {
        add('price_or_promotion_change', 'contradicts', 0.7, quality, day, [...ids, ...onsetIds],
          `涨价晚于${referenceLabel}开始下降`);
      }
    }
  }
  if (baselinePromotion.mean !== null && anomalyPromotion.mean !== null) {
    priceOrPromoAvailable = true;
    const quality = Math.min(baselinePromotion.quality, anomalyPromotion.quality);
    const ids = mergeIds(baselinePromotion, anomalyPromotion);
    if (baselinePromotion.mean >= 0.5 && anomalyPromotion.mean < 0.5) {
      promoChanged = true;
      const day = dated(firstDay(anomalyPromotion.byDate, (value) => value === 0), anomalyPromotion);
      add('price_or_promotion_change', 'supports', 0.8, quality, day, ids,
        '基线期促销活跃，异常期促销结束');
      if (options.useTemporal !== false && salesDropDay && day && day > salesDropDay) {
        add('price_or_promotion_change', 'contradicts', 0.7, quality, day, [...ids, ...onsetIds],
          `促销结束晚于${referenceLabel}开始下降`);
      }
    }
  }
  if (priceOrPromoAvailable && !priceChanged && !promoChanged) {
    add('price_or_promotion_change', 'contradicts', 0.7,
      Math.max(Math.min(baselinePrice.quality, anomalyPrice.quality),
        Math.min(baselinePromotion.quality, anomalyPromotion.quality)),
      undefined, mergeIds(baselinePrice, anomalyPrice, baselinePromotion, anomalyPromotion),
      '未观察到涨价或促销结束');
  }

  // Bind timing to existing support. Never create a second vote for the same measurement.
  const conversion=evidence.find(e=>e.cause==='conversion_decline'&&e.polarity==='supports');
  const traffic=evidence.find(e=>e.cause==='traffic_decline'&&e.polarity==='supports');
  const window=controls.timeline && options.useTemporal!==false && salesMetric==='units_sold' &&
      conversion && (traffic||priceChanged||promoChanged)
    ? inspectFunnel(diagnosisCase,observations) : undefined;
  const beforeOffer=window?.timing.outcome==='before_offer'&&
    evidence.some(e=>e.cause==='price_or_promotion_change'&&e.polarity==='supports'&&
      e.eventDay===window.timing.eventDay);
  if(window&&conversion&&(beforeOffer||window.timing.outcome==='joint'&&traffic)){
    const attach=(fact:Evidence,text:string)=>{
      fact.timing=window.timing;
      fact.observationIds=[...new Set([...fact.observationIds,...window.ids])];
      fact.explanation=text;
    };
    if(beforeOffer){
      attach(conversion,'连续有货日的支付转化与销量先下降，之后才发生调价或促销变化');
    }else if(traffic){
      attach(conversion,'在相同星期的可比有货日，支付转化与销量同步下降');
      attach(traffic,'在相同星期的可比有货日，访客量与销量同步下降');
    }
  }

  // Falling orders/visitor can be a downstream symptom of stockout or a
  // changed offer. Count that as counterevidence to an *independent*
  // conversion explanation, while preserving the observed rate decline.
  if (evidence.some((item) => item.cause === 'conversion_decline' && item.polarity === 'supports')) {
    const zeroDays = [...anomalyStock.rawByDate].filter(([, values]) => values.some((value) => value === 0));
    const ordersOnZeroDays = zeroDays.filter(([day]) => (anomalyOrders.byDate.get(day) ?? Infinity) <= 1);
    if (!priorConversion && zeroDays.length && ordersOnZeroDays.length / zeroDays.length >= 0.5) {
      add('conversion_decline', 'contradicts', 0.8,
        Math.min(anomalyStock.quality, anomalyOrders.quality), undefined,
        mergeIds(anomalyStock, anomalyOrders),
        '转化率下降与缺货时段重合，可能是缺货的结果，不能单独归因');
    }
    if ((priceChanged || promoChanged) && !beforeOffer) {
      add('conversion_decline', 'contradicts', 0.7,
        Math.max(Math.min(baselinePrice.quality, anomalyPrice.quality),
          Math.min(baselinePromotion.quality, anomalyPromotion.quality)), undefined,
        mergeIds(baselinePrice, anomalyPrice, baselinePromotion, anomalyPromotion),
        '转化率下降可能受涨价或促销结束影响，不能单独归因');
    }
  }

  const missingSales: Metric[] = baselineSales.mean === null || anomalySales.mean === null
    ? ['units_sold', 'paid_orders'] : [];
  const missingFor: Record<Cause, Metric[]> = {
    stockout: anomalyStock.mean === null ? ['stock_on_hand'] : [],
    traffic_decline: baselineVisitors.mean === null || anomalyVisitors.mean === null ? ['visitors'] : [],
    conversion_decline: [
      ...(baselineVisitors.mean === null || anomalyVisitors.mean === null ? ['visitors' as const] : []),
      ...(baselineOrders.mean === null || anomalyOrders.mean === null ? ['paid_orders' as const] : []),
      ...((baselineConversion.mean === null || anomalyConversion.mean === null) &&
        baselineVisitors.mean !== null && anomalyVisitors.mean !== null &&
        baselineOrders.mean !== null && anomalyOrders.mean !== null
        ? ['paid_orders' as const, 'visitors' as const] : []),
    ],
    price_or_promotion_change: !priceOrPromoAvailable ? ['price', 'promotion_active'] : [],
  };
  const ranking: RankedHypothesis[] = CAUSES.map((cause) => {
    const relevant = evidence.filter((item) => item.cause === cause);
    const signedScore = relevant.reduce((sum, item) => sum +
      (item.polarity === 'supports' ? 1 : -1) * item.strength * item.quality * item.temporalMatch, 0);
    return {
      caseId: diagnosisCase.caseId,
      cause,
      score: Number(signedScore.toFixed(4)),
      supportEvidenceIds: relevant.filter((item) => item.polarity === 'supports').map((item) => item.evidenceId),
      contradictionEvidenceIds: relevant.filter((item) => item.polarity === 'contradicts').map((item) => item.evidenceId),
      missingMetrics: distinctMetrics([...missingSales, ...missingFor[cause]]),
    };
  }).sort((a, b) => b.score - a.score || CAUSES.indexOf(a.cause) - CAUSES.indexOf(b.cause));

  // A sales decline is a precondition for interpretation, not another cause.
  if (!salesDrop) {
    for (const item of ranking) item.score = Math.min(0, item.score);
    ranking.sort((a, b) => b.score - a.score || CAUSES.indexOf(a.cause) - CAUSES.indexOf(b.cause));
  }
  return { evidence, ranking };
}
