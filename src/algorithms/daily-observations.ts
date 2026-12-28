import type { DiagnosisCase, Metric, Observation } from '../domain/contracts.ts';

/** Inputs already share the same day, metric and unit. Never silently reconcile sources. */
export function dailyDisagreement(values: Iterable<number | null>): boolean {
  let first: number | undefined;
  for (const value of values) {
    if (value === null) continue;
    if (first !== undefined && value !== first) return true;
    first = value;
  }
  return false;
}

/** The report snapshot predates the business day it claims to measure. */
export function predatesObservedDay(row: Observation): boolean {
  return row.status === 'ok' && row.sourceUpdatedAt !== null &&
    Date.parse(row.sourceUpdatedAt) < Date.parse(`${row.observedDate}T00:00:00Z`);
}

export function hasWindowCoverage(
  observations: Observation[], metric: Metric, start: string, end: string,
): boolean {
  const days = new Set(observations.filter(row => row.metric === metric &&
    row.status === 'ok' && row.value !== null && row.observedDate >= start &&
    row.observedDate <= end).map(row => row.observedDate));
  const windowDays = Math.round((Date.parse(`${end}T00:00:00Z`) -
    Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
  return days.size >= Math.ceil(windowDays / 2);
}

export function hasSufficientPair(
  diagnosisCase: DiagnosisCase, observations: Observation[], metric: Metric,
): boolean {
  return hasWindowCoverage(observations, metric,
    diagnosisCase.baselineWindow.start, diagnosisCase.baselineWindow.end) &&
    hasWindowCoverage(observations, metric,
      diagnosisCase.anomalyWindow.start, diagnosisCase.anomalyWindow.end);
}

/** Prefer item volume. Use orders as a proxy only when item coverage is inadequate. */
export function usableSalesMetric(diagnosisCase: DiagnosisCase, observations: Observation[]) {
  if (hasSufficientPair(diagnosisCase, observations, 'units_sold')) return 'units_sold';
  if (hasSufficientPair(diagnosisCase, observations, 'paid_orders')) return 'paid_orders';
}
