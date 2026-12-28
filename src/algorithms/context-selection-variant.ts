import {
  estimateTokensHeuristic, type ContextCategory, type ContextChunk, type ContextSelection,
  type SelectedContextChunk,
} from './context-budget.ts';

const groups: ReadonlySet<ContextCategory> = new Set([
  'sales_change', 'traffic_change', 'stockout', 'price_change', 'promotion_change', 'counter_evidence', 'other',
]);
const counter: ContextCategory = 'counter_evidence';

function describe(chunk: ContextChunk, index: number, count: (text: string) => number) {
  const value = chunk.importance ?? 0.5;
  if (!groups.has(chunk.category)) throw new Error('Unknown evidence category');
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Invalid importance');
  if (!chunk.summaryText?.trim() || !chunk.fullText?.trim()) throw new Error('Evidence text cannot be empty');
  const full = count(chunk.fullText), summary = count(chunk.summaryText);
  if (![full, summary].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error('A nonempty text must have a positive integer count');
  }
  const cost = Math.min(full, summary);
  return { chunk, index, value, cost, extra: full - cost };
}
type Entry = ReturnType<typeof describe>;

/**
 * This experimental selector sees only the adapter's coarse categories and importance.
 * Prefer a supported factor plus counterevidence when possible, then the largest number of
 * distinct trusted categories. A candidate is admissible only if enough tokens remain for
 * the cheapest representatives of the still required categories. No text is rewritten.
 */
export function selectBalancedContext(
  chunks: readonly ContextChunk[],
  budgetTokens: number,
  count: (text: string) => number = estimateTokensHeuristic,
): ContextSelection {
  if (!Number.isSafeInteger(budgetTokens) || budgetTokens < 0) throw new Error('Invalid budget');
  const ids = new Set<string>();
  const entries = chunks.map((chunk, index) => {
    if (!chunk.id?.trim() || ids.has(chunk.id)) throw new Error('Empty or duplicate evidence id');
    ids.add(chunk.id);
    return describe(chunk, index, count);
  });
  const trusted = entries.filter(e => e.chunk.category !== 'other' && e.value >= 0.5)
    .sort((a, b) => b.value - a.value || a.cost - b.cost || a.index - b.index);
  const prices = new Map<ContextCategory, number>();
  for (const { chunk, cost } of trusted) {
    prices.set(chunk.category, Math.min(prices.get(chunk.category) ?? Infinity, cost));
  }
  const supports = [...prices].filter(([category]) => category !== counter).sort((a, b) => a[1] - b[1]);
  const opposingCost = prices.get(counter) ?? Infinity;
  const firstCost = supports[0]?.[1] ?? Infinity;
  const reserveCounter = opposingCost <= budgetTokens &&
    (firstCost > budgetTokens || firstCost <= budgetTokens - opposingCost);
  let quota = 0;
  let spare = budgetTokens - (reserveCounter ? opposingCost : 0);
  for (const [, price] of supports) {
    if (price > spare) break;
    spare -= price;
    quota++;
  }

  let remaining = budgetTokens;
  const chosen = new Set<Entry>();
  const covered = new Set<ContextCategory>();
  const summaries = new Set<string>();
  function keep(e: Entry) {
    remaining -= e.cost;
    chosen.add(e);
    covered.add(e.chunk.category);
    summaries.add(e.chunk.summaryText.trim());
  }

  // At most six business categories. This scan is independent of the numeric window size.
  for (const entry of trusted) {
    const category = entry.chunk.category;
    if (covered.has(category) || entry.cost > remaining) continue;
    if (category === counter && !reserveCounter) continue;
    const newSupportCount = covered.size - Number(covered.has(counter)) + Number(category !== counter);
    if (newSupportCount > quota) continue;
    let funds = remaining - entry.cost;
    if (reserveCounter && category !== counter && !covered.has(counter)) funds -= opposingCost;
    const unmet = quota - newSupportCount;
    const cheapest = supports.filter(([key]) => !covered.has(key) && key !== category).slice(0, unmet);
    for (const [, price] of cheapest) funds -= price;
    if (cheapest.length === unmet && funds >= 0) keep(entry);
  }

  // Repeated summaries remain available as extra source records after unique information.
  const priority = (e: Entry) => e.value / Math.sqrt(e.cost);
  const rest = entries.filter(e => !chosen.has(e)).sort((a, b) =>
    priority(b) - priority(a) || a.cost - b.cost || a.index - b.index);
  for (const e of rest) if (e.cost <= remaining && !summaries.has(e.chunk.summaryText.trim())) keep(e);
  for (const e of rest) if (e.cost <= remaining && !chosen.has(e)) keep(e);

  const upgrades = [...chosen].filter(e => e.extra > 0)
    .sort((a, b) => b.value / b.extra - a.value / a.extra || a.extra - b.extra || a.index - b.index);
  const upgraded = new Set<Entry>();
  for (const e of upgrades) {
    if (remaining < e.extra) continue;
    remaining -= e.extra;
    upgraded.add(e);
  }
  const items = [...chosen].map((e): SelectedContextChunk => {
    const full = e.extra === 0 || upgraded.has(e);
    return {
      id: e.chunk.id, category: e.chunk.category, mode: full ? 'full' : 'summary',
      text: full ? e.chunk.fullText : e.chunk.summaryText, estimatedTokens: e.cost + (full ? e.extra : 0),
    };
  });
  return {
    items, omittedIds: entries.filter(e => !chosen.has(e)).map(e => e.chunk.id),
    estimatedTokens: budgetTokens - remaining,
  };
}
