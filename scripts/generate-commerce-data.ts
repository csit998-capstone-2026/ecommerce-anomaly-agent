import { createHash } from 'node:crypto';
import { METRIC_UNITS, type Cause, type Metric, type Observation } from '../src/domain/contracts.ts';
import type { BusinessDataset } from '../src/data/json-tools.ts';

type Split = 'development' | 'evaluation';
type Stratum = Cause | 'mixed' | 'insufficient';
type Shape = 'step' | 'recover' | 'alternating' | 'ramp' | 'late' | 'pulse' | 'weekend';
type Event = { cause: Cause; shape: Shape; offset?: number; priceMode?: 'markup' | 'campaign_end' };
type Gap = 'sales_source_conflict' | 'sparse_sales' | 'outdated_sales' | 'no_material_decline' |
  'unreported_sales' | 'unavailable_drivers';
type Design = { family: string; events: Event[]; gap?: Gap };
type Label = { caseId: string; causes: Cause[]; decisionSupported: boolean };
type Annotation = { caseId: string; stratum: Stratum; family: string; causeOnsetDays: Partial<Record<Cause, string>>;
  expectedGaps: Gap[]; notes: string };

const S: Cause = 'stockout', T: Cause = 'traffic_decline', C: Cause = 'conversion_decline',
  P: Cause = 'price_or_promotion_change';
const event = (cause: Cause, shape: Shape, offset = 0): Event => ({ cause, shape, offset });
const price = (shape: Shape, mode: 'markup' | 'campaign_end', offset = 0): Event =>
  ({ cause: P, shape, offset, priceMode: mode });
const design = (family: string, ...events: Event[]): Design => ({ family, events });

// Define the event and the observability label before generating observations.
// The two sets share a sales funnel but hold out different patterns within each stratum.
const catalog: Record<Split, Record<Stratum, Design[]>> = {
  development: {
    stockout: [design('stock-unavailable-throughout', event(S, 'step')), design('stock-restored', event(S, 'recover'))],
    traffic_decline: [design('source-loss', event(T, 'step')), design('source-restored', event(T, 'recover'))],
    conversion_decline: [design('checkout-break', event(C, 'step')), design('checkout-fixed', event(C, 'recover'))],
    price_or_promotion_change: [design('list-price-increase', price('step', 'markup')),
      design('coupon-ended', price('step', 'campaign_end'))],
    mixed: [design('traffic-then-outage', event(T, 'step'), event(S, 'late')),
      design('checkout-then-price', event(C, 'recover'), price('late', 'markup'))],
    insufficient: [{ family: 'missing-item-sales', events: [event(T, 'step')], gap: 'unreported_sales' },
      { family: 'metrics-feed-down', events: [event(C, 'step')], gap: 'unavailable_drivers' }],
  },
  evaluation: {
    stockout: [design('two-supply-gaps', event(S, 'pulse')), design('intermittent-delivery', event(S, 'alternating')),
      design('late-supply-stop', event(S, 'late'))],
    traffic_decline: [design('channel-taper', event(T, 'ramp')), design('campaign-pauses', event(T, 'pulse')),
      design('weekend-placement-lost', event(T, 'weekend'))],
    conversion_decline: [design('phased-checkout-rollout', event(C, 'ramp')),
      design('payment-provider-flaps', event(C, 'alternating')), design('late-page-change', event(C, 'late'))],
    price_or_promotion_change: [design('staged-markup', price('ramp', 'markup')),
      design('short-campaigns-lapse', price('pulse', 'campaign_end')),
      design('late-list-price-increase', price('late', 'markup'))],
    mixed: [design('outage-then-exposure-loss', event(S, 'recover'), event(T, 'late')),
      design('checkout-and-channel-taper', event(C, 'pulse'), event(T, 'ramp', 1)),
      design('coupon-ends-and-deliveries-slip', price('step', 'campaign_end'), event(S, 'alternating', 2))],
    insufficient: [{ family: 'two-sales-ledgers-disagree', events: [event(T, 'step')], gap: 'sales_source_conflict' },
      { family: 'infrequent-ledger-snapshots', events: [event(C, 'step')], gap: 'sparse_sales' },
      { family: 'archived-ledger-only', events: [event(T, 'step')], gap: 'outdated_sales' },
      { family: 'ordinary-weekly-variation', events: [], gap: 'no_material_decline' }],
  },
};

const metrics = Object.keys(METRIC_UNITS) as Metric[];
const dayMs = 86_400_000;
function digest(key: string) { return createHash('sha256').update(key).digest('hex'); }
function randomStream(key: string) {
  let state = Number.parseInt(digest(key).slice(0, 8), 16);
  return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function exposure(ev: Event, day: number, length: number, weekday: number): number {
  const i = day - (ev.offset ?? 0);
  if (i < 0) return 0;
  switch (ev.shape) {
    case 'step': return 1;
    case 'recover': return i < Math.ceil(length * 0.6) ? 1 : 0;
    case 'alternating': return i % 3 !== 2 ? 1 : 0;
    case 'ramp': return Math.min(1, (i + 1) / Math.max(2, length / 2));
    case 'late': return i >= Math.floor(length / 3) ? 1 : 0;
    case 'pulse': return (i <= Math.floor(length / 4) || (i >= Math.ceil(length / 2) && i < length - 1)) ? 1 : 0;
    case 'weekend': return weekday === 0 || weekday === 6 ? 1 : 0;
  }
}

function generateCase(key: string, stratum: Stratum, scenario: Design) {
  const rng = randomStream(key);
  const baseDays = rng() < 0.5 ? 7 : 14;
  const anomalyDays = rng() < 0.5 ? 7 : 14;
  const first = Date.UTC(2025, 0, 1) + Math.floor(rng() * 400) * dayMs;
  const date = (index: number) => new Date(first + index * dayMs).toISOString().slice(0, 10);
  const id = digest(key + '/id').slice(0, 16);
  const caseId = 'c-' + id;
  const diagnosisCase = {
    schemaVersion: 1 as const, caseId, storeId: 's-' + digest(key + '/store').slice(0, 6),
    skuId: 'p-' + digest(key + '/sku').slice(0, 8),
    baselineWindow: { start: date(0), end: date(baseDays - 1) },
    anomalyWindow: { start: date(baseDays), end: date(baseDays + anomalyDays - 1) },
  };
  const baseVisitors = 300 + Math.floor(rng() * 1000);
  const baseConversion = 0.075 + rng() * 0.10;
  const piecesPerOrder = 1.02 + rng() * 0.8;
  const normalPrice = 30 + Math.round(rng() * 17500) / 100;
  const amplitude = 0.67 + rng() * 0.18;
  const priceFactor = 0.12 + rng() * 0.15;
  const weekendMultiplier = 1.06 + rng() * 0.16;
  // A baseline campaign can stay active in any stratum. Its mere presence
  // cannot label an example as a promotion change.
  const hasCampaign = scenario.events.some(e => e.priceMode === 'campaign_end') ||
    Number.parseInt(digest(key + '/baseline-campaign')[0]!, 16) < 8;
  const causeOnsetDays: Partial<Record<Cause, string>> = {};
  const observations: Observation[] = [];
  for (let i = 0; i < baseDays + anomalyDays; i++) {
    const day = i - baseDays, observedDate = date(i), weekday = new Date(first + i * dayMs).getUTCDay();
    let traffic = 1, conversion = 1, currentPrice = normalPrice, promotion = hasCampaign ? 1 : 0, available = true;
    for (const e of scenario.events) {
      const amount = exposure(e, day, anomalyDays, weekday);
      if (amount === 0) continue;
      causeOnsetDays[e.cause] ??= observedDate;
      switch (e.cause) {
        case 'stockout': available = false; break;
        case 'traffic_decline': traffic *= 1 - amplitude * amount; break;
        case 'conversion_decline': conversion *= 1 - amplitude * amount; break;
        case 'price_or_promotion_change':
          if (e.priceMode === 'markup') currentPrice *= 1 + priceFactor * amount;
          else promotion = 0;
          conversion *= 1 - amplitude * 0.81 * amount;
          break;
      }
    }
    const visitors = Math.round(baseVisitors * (weekday === 0 || weekday === 6 ? weekendMultiplier : 1) *
      (0.975 + rng() * 0.05) * traffic);
    const orders = available ? Math.round(visitors * baseConversion * conversion * (0.98 + rng() * 0.04)) : 0;
    const units = Math.max(orders, Math.round(orders * piecesPerOrder * (0.985 + rng() * 0.03)));
    const values: Record<Metric, number> = {
      visitors, paid_orders: orders, units_sold: units, stock_on_hand: available ? units + 25 + Math.floor(rng() * 95) : 0,
      price: Math.round(currentPrice * 100) / 100, promotion_active: promotion,
    };
    for (const metric of metrics) {
      const sales = metric === 'units_sold';
      const missing = (scenario.gap === 'unreported_sales' && sales) ||
        (scenario.gap === 'sparse_sales' && sales && i % 4 !== 0);
      const failed = scenario.gap === 'unavailable_drivers' && day >= 0 &&
        ['visitors', 'stock_on_hand', 'price', 'promotion_active'].includes(metric);
      const row: Observation = {
        schemaVersion: 1, caseId, storeId: diagnosisCase.storeId, skuId: diagnosisCase.skuId,
        observationId: id + '-' + i + '-' + metrics.indexOf(metric),
        observedDate, metric, unit: METRIC_UNITS[metric], value: missing || failed ? null : values[metric],
        source: 'export-A', status: failed ? 'error' : missing ? 'missing' : 'ok',
        ...(failed ? { error: 'snapshot unavailable' } : {}),
        sourceUpdatedAt: missing || failed ? null : (sales && scenario.gap === 'outdated_sales' ? date(i - 1) : observedDate) + 'T23:50:00Z',
        fetchedAt: date(i + 1) + 'T01:00:00Z',
      };
      observations.push(row);
      if (sales && row.status === 'ok') {
        // Normal reconciliation uses the same ledger name as conflicting
        // records. Only its disagreement with the daily value indicates a gap.
        const disagrees = scenario.gap === 'sales_source_conflict' && day >= 0;
        if (disagrees || i % 3 === 0) {
          observations.push({ ...row, observationId: row.observationId + '-b', source: 'export-B',
            value: disagrees ? Math.max(units + 1, Math.round(baseVisitors * baseConversion * piecesPerOrder)) : units });
        }
      }
    }
  }
  const decisionSupported = stratum !== 'insufficient';
  const causes = decisionSupported ? scenario.events.map(e => e.cause) : [];
  const label: Label = { caseId, causes, decisionSupported };
  const notes = scenario.gap === 'no_material_decline' ? '无干预，整周对照控制固定周内效应。' :
    scenario.gap ? '测量条件限制了归因，潜在干预仅供评审检查，预期保留判断。' :
    '标签来自预设经营干预。价格和促销通过转化率影响订单，库存为营业前可售量。';
  const annotation: Annotation = { caseId, stratum, family: scenario.family, causeOnsetDays,
    expectedGaps: scenario.gap ? [scenario.gap] : [], notes };
  return { data: { diagnosisCase, observations, synthetic: true, provenance: 'synthetic-mock-commerce-v1' }, label, annotation };
}

export function generateCommerceData(seed: number, split: Split): {
  datasets: BusinessDataset[]; labels: Label[]; annotations: Annotation[];
} {
  if (!Number.isSafeInteger(seed)) throw new Error('seed must be a safe integer');
  if (split !== 'development' && split !== 'evaluation') throw new Error('unknown split');
  const catalogEntries = Object.entries(catalog[split]) as [Stratum, Design[]][];
  const perClass = split === 'development' ? 4 : 12;
  const cases = catalogEntries.flatMap(([stratum, families]) => Array.from({ length: perClass }, (_, i) =>
    generateCase([seed, split, stratum, i].join('/'), stratum, families[i % families.length]!)));
  cases.sort((a, b) => a.data.diagnosisCase.caseId.localeCompare(b.data.diagnosisCase.caseId, 'en'));
  return { datasets: cases.map(c => c.data), labels: cases.map(c => c.label), annotations: cases.map(c => c.annotation) };
}
