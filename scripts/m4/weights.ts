import type { Cause } from '../../src/domain/contracts.ts';
import type { M4Options } from './types.ts';

const unit = (x: number) => Number.isFinite(x) && x >= 0 && x <= 1;
const signed = (x: number) => Number.isFinite(x) && Math.abs(x) <= 1;

/** Minimize sum((N + b(L-N) - y)^2) + lambda*(b-prior)^2 for each cause. */
export function fitTextWeight(cause: Cause, options: M4Options = {}) {
  const { reviews = [], prior = 0.25, regularization = 4 } = options;
  if (!unit(prior) || !Number.isFinite(regularization) || regularization <= 0) {
    throw new RangeError('Invalid M4 prior or regularization');
  }
  let numerator = regularization * prior;
  let denominator = regularization;
  let reviewCount = 0;
  for (const row of reviews) {
    if (row.cause !== cause) continue;
    if (!signed(row.numeric) || !signed(row.text) || ![-1, 0, 1].includes(row.target)) {
      throw new RangeError('Invalid M4 review');
    }
    const delta = row.text - row.numeric;
    numerator += delta * (row.target - row.numeric);
    denominator += delta * delta;
    reviewCount++;
  }
  const baseTextWeight = Math.min(1, Math.max(0, numerator / denominator));
  return { baseTextWeight, reviewCount };
}

/** Single-source fallback also covers fitted weights at the interval endpoints. */
export function dynamicWeights(b: number, numericQuality: number, textQuality: number) {
  if (![b, numericQuality, textQuality].every(unit)) throw new RangeError('Invalid M4 weight input');
  if (!textQuality) return { numericWeight: numericQuality ? 1 : 0, textWeight: 0 };
  if (!numericQuality) return { numericWeight: 0, textWeight: 1 };
  const textWeight = b * textQuality / ((1 - b) * numericQuality + b * textQuality);
  return { numericWeight: 1 - textWeight, textWeight };
}
