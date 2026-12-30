import type { Cause, DiagnosisCase, Evidence, Metric, Observation } from '../../src/domain/contracts.ts';
import type { RankingResult } from '../../src/algorithms/ranking.ts';
import type { TextExtractor } from './extractor.ts';

/** M3 supplies only records already authorized for this case and for the selected extractor. */
export interface TextRecord {
  caseId: string;
  storeId: string;
  skuId: string;
  recordId: string;
  source: string;
  observedDate: string;
  text: string;
}

export interface M4Input {
  diagnosisCase: DiagnosisCase;
  observations: Observation[];
  records?: readonly TextRecord[];
}

/** Offline review of an earlier case on the same signed score scale. */
export interface Review {
  cause: Cause;
  numeric: number;
  text: number;
  target: -1 | 0 | 1;
}

export interface M4Options {
  extract?: TextExtractor;
  timeoutMs?: number;
  signal?: AbortSignal;
  minSalesDeclineRatio?: number;
  reviews?: readonly Review[];
  prior?: number;
  regularization?: number;
}

export interface TextEvent {
  cause: Cause;
  day: string;
  polarity: Evidence['polarity'];
  timing: 'before' | 'concurrent' | 'later' | 'unknown';
  references: { recordId: string; source: string; quote: string }[];
  conflict?: 'opposing_text' | 'numeric_disagreement';
}

export interface HybridCandidate {
  cause: Cause;
  /** Normalized branch scores. Missing evidence is distinct from neutral evidence. */
  numeric: number | null;
  text: number | null;
  numericQuality: number;
  textQuality: number;
  baseTextWeight: number;
  reviewCount: number;
  numericWeight: number;
  textWeight: number;
  score: number | null;
  missingMetrics: Metric[];
  supportEvidenceIds: string[];
  contradictionEvidenceIds: string[];
  events: TextEvent[];
  checks: { day: string; metrics: Metric[]; reason: 'opposing_text' | 'numeric_disagreement' | 'missing_metric' }[];
}

/** M5 v1 consumes only RankingResult. Review clients can additionally consume hybrid. */
export interface M4Result extends RankingResult {
  hybrid: {
    version: 1;
    caseId: string;
    sales: 'decline' | 'normal' | 'unverified';
    onset?: string;
    extraction: 'not_requested' | 'skipped' | 'ok' | 'invalid' | 'timeout' | 'failed';
    rejectedEvents: number;
    nonExecutedEvents: number;
    numericScale: number;
    ranking: HybridCandidate[];
    topTwoGap: number | null;
  };
}
