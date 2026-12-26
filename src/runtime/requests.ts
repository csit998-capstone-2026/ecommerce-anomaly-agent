import { createHash } from 'node:crypto';
import type { BusinessDataset } from '../data/json-tools.ts';

export class HttpRequestError extends Error {
  readonly status: number;
  readonly allow?: string;
  readonly code?: string;
  constructor(status: number, message: string, allow?: string, code?: string) {
    super(message);
    this.status = status;
    this.allow = allow;
    this.code = code;
  }
}

// The digest binds a parsed JSON snapshot, not an account or an authorization.
// Object order is irrelevant. Lists retain their order, including source rows.
function canonical(value: unknown, depth = 0): string {
  if (depth > 32 || (typeof value === 'number' && !Number.isFinite(value))) {
    throw new HttpRequestError(400, 'Invalid JSON structure');
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(item => canonical(item, depth+1)).join(',') + ']';
  const row = value as Record<string,unknown>;
  return '{' + Object.keys(row).sort().map(key => JSON.stringify(key) + ':' + canonical(row[key], depth+1)).join(',') + '}';
}

export function versionOf(input: BusinessDataset): string {
  return digestOf(input);
}

export function digestOf(input:unknown):string {
  return createHash('sha256').update(canonical(input)).digest('hex');
}

export function submissionKey(value?: string | string[]): string | undefined {
  if (value === undefined) return;
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value)) {
    throw new HttpRequestError(400,'Invalid Idempotency-Key',undefined,'INVALID_KEY');
  }
  // Do not retain the client-supplied key in the history or a diagnostic log.
  return createHash('sha256').update(value).digest('hex');
}
