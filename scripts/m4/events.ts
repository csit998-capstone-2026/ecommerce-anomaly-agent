import type { Cause, DiagnosisCase, Evidence } from '../../src/domain/contracts.ts';
import type { M4Options, M4Result, TextEvent, TextRecord } from './types.ts';

type Extraction = Pick<M4Result['hybrid'], 'extraction' | 'rejectedEvents' | 'nonExecutedEvents'> & {
  events: TextEvent[];
};

function empty(extraction: Extraction['extraction']): Extraction {
  return { extraction, events: [], rejectedEvents: 0, nonExecutedEvents: 0 };
}

function nonempty(s: unknown): s is string {
  return typeof s === 'string' && s.trim().length > 0;
}

/** Fail closed before any provider sees records. Never send an unchecked extra property. */
export function checkRecords(scope: DiagnosisCase, rows: readonly TextRecord[]) {
  if (!Array.isArray(rows) || rows.length > 100) throw new Error('Invalid M4 text batch');
  const records = new Map<string, TextRecord>();
  let chars = 0;
  for (const row of rows) {
    const { caseId, storeId, skuId, recordId, observedDate, source, text } = row;
    const timestamp = Date.parse(observedDate + 'T00:00:00Z');
    if (caseId !== scope.caseId || storeId !== scope.storeId || skuId !== scope.skuId ||
        !nonempty(recordId) || recordId.length > 128 || records.has(recordId) ||
        !nonempty(source) || source.length > 128 || !nonempty(text) ||
        !Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== observedDate ||
        observedDate < scope.anomalyWindow.start || observedDate > scope.anomalyWindow.end) {
      throw new Error('Invalid, duplicate or out-of-scope M4 text record');
    }
    chars += text.length;
    if (chars > 64000) throw new Error('M4 text batch too large');
    records.set(recordId, Object.freeze({ caseId, storeId, skuId, recordId, observedDate, source, text }));
  }
  return records;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseEvents(raw: unknown, records: Map<string, TextRecord>, causes: Cause[], onset?: string) {
  if (!object(raw) || !Array.isArray(raw.events) || raw.events.length > 400) return empty('invalid');
  const result = empty('ok');
  const grouped = new Map<string, TextEvent>();
  for (const item of raw.events) {
    const row = object(item) && typeof item.recordId === 'string' ? records.get(item.recordId) : undefined;
    if (!row || !object(item) || !causes.includes(item.cause as Cause) ||
        item.eventDay !== row.observedDate || !nonempty(item.quote) ||
        item.quote.length > 1000 || !row.text.includes(item.quote) ||
        (item.polarity !== 'supports' && item.polarity !== 'contradicts') ||
        !['executed', 'planned', 'uncertain'].includes(item.status as string)) {
      result.rejectedEvents++;
      continue;
    }
    if (item.status !== 'executed') {
      result.nonExecutedEvents++;
      continue;
    }
    const day = row.observedDate;
    const cause = item.cause as Cause;
    const polarity: Evidence['polarity'] = item.polarity;
    // One directional vote per business day and cause. Retain the underlying citations.
    const key = [cause, day, polarity].join('/');
    const event: TextEvent = grouped.get(key) ?? {
      cause, day, polarity, references: [],
      timing: !onset ? 'unknown' : day < onset ? 'before' : day === onset ? 'concurrent' : 'later',
    };
    if (!event.references.some(ref => ref.recordId === row.recordId && ref.quote === item.quote)) {
      event.references.push({ recordId: row.recordId, source: row.source, quote: item.quote });
    }
    grouped.set(key, event);
  }
  for (const [, event] of [...grouped].sort(([a], [b]) => a.localeCompare(b))) {
    event.references.sort((a, b) => a.recordId.localeCompare(b.recordId) || a.quote.localeCompare(b.quote));
    result.events.push(event);
  }
  if (!result.events.length && result.rejectedEvents) result.extraction = 'invalid';
  return result;
}

export async function collectEvents(records: Map<string, TextRecord>, causes: Cause[],
    onset: string | undefined, triggered: boolean, options: M4Options): Promise<Extraction> {
  const { extract, signal, timeoutMs = 10000 } = options;
  signal?.throwIfAborted();
  if (!extract || !records.size) return empty('not_requested');
  if (!triggered) return empty('skipped');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
    throw new RangeError('Invalid M4 extraction timeout');
  }
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  // Bound the wait even when a custom extractor ignores its cancellation signal.
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(new Error('M4 extraction cancelled'));
    combined.addEventListener('abort', abort, { once: true });
  });
  try {
    const request = Promise.resolve().then(() => {
      combined.throwIfAborted();
      return extract([...records.values()], combined);
    });
    const output = await Promise.race([request, stopped]);
    combined.throwIfAborted();
    return parseEvents(output, records, causes, onset);
  } catch {
    signal?.throwIfAborted();
    return empty(deadline.signal.aborted ? 'timeout' : 'failed');
  } finally {
    clearTimeout(timer);
    combined.removeEventListener('abort', abort);
  }
}
