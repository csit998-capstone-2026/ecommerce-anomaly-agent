import { METRIC_UNITS, type Metric, type ToolDecision } from '../domain/contracts.ts';

export type PermissionMode = 'safe' | 'ask' | 'allow-all';
export type SourceState = 'healthy' | 'stale' | 'unavailable';

/** The model or workflow proposes a specific business-data tool call. */
export interface ToolCallRequest {
  caseId: string;
  toolName: string;
  sourceSlug: string;
  metric: Metric;
  operation: 'read' | 'write';
  /** Data sensitivity or operational impact, from 0 to 1. */
  businessRisk: number;
}

export interface ToolGateContext {
  permissionMode: PermissionMode;
  activeSourceSlugs: ReadonlySet<string>;
  sourceStates: Readonly<Record<string, SourceState>>;
  /** Metrics required and authorized for this diagnosis. */
  allowedMetrics: ReadonlySet<Metric>;
  /** Optional declared capabilities for each tool. */
  toolMetrics?: Readonly<Record<string, readonly Metric[]>>;
  prerequisiteMet: boolean;
  /** Approval for this exact proposed call, supplied by the caller. */
  approvalGranted?: boolean;
  /** Optional trusted snapshot of the approved proposal. A mismatch requires a new approval. */
  approvalScope?: Readonly<ToolCallRequest>;
}

type Proposal = Pick<ToolCallRequest, 'caseId' | 'toolName' | 'metric'>;

function decision(request: Proposal, action: ToolDecision['action'], reason: string): ToolDecision {
  return { caseId: request.caseId, toolName: request.toolName, action, reason };
}

function approvedFor(request: ToolCallRequest, context: ToolGateContext): boolean {
  if (!Object.hasOwn(context, 'approvalGranted') || context.approvalGranted !== true) return false;
  // Legacy, trusted callers attest to this exact request with a boolean.
  // Once a scope is supplied, never fall back to the boolean on a bad match.
  if (!('approvalScope' in context)) return true;
  const scope = context.approvalScope;
  const fields = ['caseId', 'toolName', 'sourceSlug', 'metric', 'operation', 'businessRisk'] as const;
  return Object.hasOwn(context, 'approvalScope') && !!scope &&
    fields.every(key => Object.hasOwn(scope, key) && scope[key] === request[key]);
}

function isMember<T>(set: ReadonlySet<T>, value: T): boolean {
  return typeof set?.has === 'function' && set.has(value) === true;
}

/**
 * Deterministic pre-execution gate. It does not pick a tool for the Agent;
 * it decides whether the proposed call may execute, must stop, or needs a
 * human approval. The data adapter must enforce scope/authorization again.
 */
export function decideToolCall(request: ToolCallRequest, context: ToolGateContext): ToolDecision {
  if (!request.caseId?.trim() || !request.toolName?.trim() || !request.sourceSlug?.trim()) {
    throw new Error('caseId, toolName, and sourceSlug are required');
  }
  if (typeof request.metric !== 'string' || !Object.hasOwn(METRIC_UNITS, request.metric)) {
    throw new Error(`Unsupported metric: ${request.metric}`);
  }
  if (request.operation !== 'read' && request.operation !== 'write') throw new Error('Unsupported tool operation');
  if (!Number.isFinite(request.businessRisk) || request.businessRisk < 0 || request.businessRisk > 1) {
    throw new Error('businessRisk must be between 0 and 1');
  }
  if (!['safe', 'ask', 'allow-all'].includes(context.permissionMode)) throw new Error('Unsupported permission mode');

  // Hard stop before source activation or approval: safe mode never permits mutations.
  if (context.permissionMode === 'safe' && request.operation === 'write') {
    return decision(request, 'block', 'Write operation is blocked in safe mode');
  }
  if (!Object.hasOwn(context, 'activeSourceSlugs') || !isMember(context.activeSourceSlugs, request.sourceSlug)) {
    return decision(request, 'block', 'Data source is not active');
  }
  const sourceState = Object.hasOwn(context, 'sourceStates') && context.sourceStates &&
    Object.hasOwn(context.sourceStates, request.sourceSlug) ? context.sourceStates[request.sourceSlug] : undefined;
  if (sourceState !== 'healthy') {
    return decision(request, 'block', sourceState === 'stale' ? 'Data source is stale' : 'Data source is unavailable');
  }
  if (!Object.hasOwn(context, 'allowedMetrics') || !isMember(context.allowedMetrics, request.metric)) {
    return decision(request, 'block', 'Metric is outside this diagnosis scope');
  }
  if ('toolMetrics' in context) {
    const capabilities = Object.hasOwn(context, 'toolMetrics') && context.toolMetrics &&
      Object.hasOwn(context.toolMetrics, request.toolName) ? context.toolMetrics[request.toolName] : undefined;
    if (!Array.isArray(capabilities) || !capabilities.includes(request.metric)) {
      return decision(request, 'block', 'Tool does not provide the required metric');
    }
  }
  if (!Object.hasOwn(context, 'prerequisiteMet') || context.prerequisiteMet !== true) {
    return decision(request, 'block', 'Tool prerequisite has not been satisfied');
  }

  const needsApproval =
    request.businessRisk >= 0.7 ||
    (request.operation === 'write' && context.permissionMode === 'ask');
  if (needsApproval && !approvedFor(request, context)) {
    return decision(request, 'request_approval', 'Business risk or permission mode requires approval');
  }
  return decision(request, 'execute', 'Source, scope, prerequisite, and risk checks passed');
}

/** Trusted adapter metadata, refreshed for each read, follow-up and retry. */
export interface ReadPolicyAdapter {
  sourceSlug?(metric: Metric): string;
  sourceActive?(metric: Metric): boolean;
  sourceState?(metric: Metric): SourceState;
  toolMetrics?(toolName: string, sourceSlug: string): readonly Metric[];
  queryPolicy?(metric: Metric): { businessRisk: number; prerequisiteMet: boolean };
}

/** Local exports may omit metadata callbacks. An installed callback must answer explicitly. */
export function decideDiagnosisRead(
  proposal: Proposal, adapter: ReadPolicyAdapter, allowedMetrics: ReadonlySet<Metric>,
): ToolDecision {
  const { toolName, metric } = proposal;
  const sourceSlug = adapter.sourceSlug === undefined ? `business-${metric}` : adapter.sourceSlug(metric);
  if (typeof sourceSlug !== 'string' || !sourceSlug.trim()) {
    return decision(proposal, 'block', 'Data source is unavailable');
  }
  const active = adapter.sourceActive === undefined || adapter.sourceActive(metric) === true;
  const state = adapter.sourceState === undefined ? 'healthy' : adapter.sourceState(metric);
  const capabilities = adapter.toolMetrics === undefined ? [metric] : adapter.toolMetrics(toolName, sourceSlug);
  const policy = adapter.queryPolicy === undefined
    ? { businessRisk: 0.05, prerequisiteMet: true } : adapter.queryPolicy(metric);
  if (!policy || !Object.hasOwn(policy, 'businessRisk') || !Number.isFinite(policy.businessRisk) ||
      policy.businessRisk < 0 || policy.businessRisk > 1) {
    return decision(proposal, 'block', 'Tool policy is unavailable or invalid');
  }
  return decideToolCall({ ...proposal, sourceSlug, operation: 'read', businessRisk: policy.businessRisk }, {
    permissionMode: 'safe',
    activeSourceSlugs: active ? new Set([sourceSlug]) : new Set(),
    sourceStates: { [sourceSlug]: state },
    allowedMetrics,
    toolMetrics: { [toolName]: capabilities },
    prerequisiteMet: Object.hasOwn(policy, 'prerequisiteMet') && policy.prerequisiteMet === true,
  });
}
