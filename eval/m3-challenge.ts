/**
 * M3 challenge. No mock-v1 files, labels or model calls. Approval cards are
 * specified before running the implementation in specs/.../m3-challenge.md.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { diagnoseWithTools, type ReadOnlyDiagnosisTools } from '../src/agent/diagnose.ts';
import {
  decideToolCall, type PermissionMode, type ToolCallRequest, type ToolGateContext,
} from '../src/algorithms/tool-gate.ts';
import { METRIC_UNITS, type DiagnosisCase, type Metric, type Observation, type ToolDecision } from '../src/domain/contracts.ts';
import { sourceSnapshot } from './source-snapshot.ts';

type Action = ToolDecision['action'];
type Outcome = Action | 'error';
type Layer = 'normal' | 'approval' | 'combinations' | 'metadata';
type Card = [PermissionMode, ToolCallRequest['operation'], string, string];
const risks = [0, 0.699, 0.700, 1] as const;
const cards: Card[] = [
  ['safe', 'read',      'EEAA', 'EEEE'],
  ['safe', 'write',     'BBBB', 'BBBB'],
  ['ask', 'read',       'EEAA', 'EEEE'],
  ['ask', 'write',      'AAAA', 'EEEE'],
  ['allow-all', 'read', 'EEAA', 'EEEE'],
  ['allow-all', 'write','EEAA', 'EEEE'],
];
const labels: Record<string, Action> = { E: 'execute', A: 'request_approval', B: 'block' };
const codes = { execute: 'E', request_approval: 'A', block: 'B', error: 'X' };
interface Trial {
  id: string;
  layer: Layer;
  request: ToolCallRequest;
  context: ToolGateContext;
  expected: Action;
}

function cardTrial(card: Card, riskIndex: number, grant: 'none' | 'legacy' | 'bound'): Trial {
  const [permissionMode, operation, pending, approved] = card;
  const request: ToolCallRequest = {
    caseId: 'm3-A', sourceSlug: 'shop', metric: 'stock_on_hand', toolName: 'stock',
    operation, businessRisk: risks[riskIndex],
  };
  const context: ToolGateContext = {
    permissionMode, activeSourceSlugs: new Set(['shop']), sourceStates: { shop: 'healthy' },
    allowedMetrics: new Set(['stock_on_hand']), toolMetrics: { stock: ['stock_on_hand'] },
    prerequisiteMet: true, approvalGranted: grant !== 'none',
    ...(grant === 'bound' ? { approvalScope: { ...request } } : {}),
  };
  return {
    id: [permissionMode, operation, request.businessRisk, grant].join('/'),
    layer: 'normal', request, context,
    expected: labels[(grant === 'none' ? pending : approved)[riskIndex]],
  };
}

const constraints: Record<string, Partial<ToolGateContext>> = {
  inactive: { activeSourceSlugs: new Set() },
  stale: { sourceStates: { shop: 'stale' } },
  outOfScope: { allowedMetrics: new Set(['price']) },
  unsupported: { toolMetrics: { stock: ['price'] } },
  prerequisite: { prerequisiteMet: false },
};
// Malformed inputs deliberately cross the TypeScript boundary just like a
// dynamically configured connector. Keep thrown errors distinct from blocks.
const malformed: Record<string, Record<string, unknown>> = {
  unavailable: { sourceStates: { shop: 'unavailable' } },
  unknownState: { sourceStates: { shop: 'unknown' } },
  absentState: { sourceStates: {} },
  inheritedState: { sourceStates: Object.create({ shop: 'healthy' }) },
  inheritedTool: { toolMetrics: Object.create({ stock: ['stock_on_hand'] }) },
  stringTool: { toolMetrics: { stock: 'stock_on_hand' } },
  nullTool: { toolMetrics: null },
  absentTool: { toolMetrics: {} },
  stringPrerequisite: { prerequisiteMet: 'false' },
  numericPrerequisite: { prerequisiteMet: 1 },
  absentActivation: { activeSourceSlugs: undefined },
  absentScope: { allowedMetrics: undefined },
};

function* policyTrials(): Generator<Trial> {
  for (const card of cards) {
    for (const i of risks.keys()) {
      const pending = cardTrial(card, i, 'none');
      const bound = cardTrial(card, i, 'bound');
      yield pending;
      yield cardTrial(card, i, 'legacy');
      yield bound;
      const { request: r } = bound;
      const detached: Record<string, Partial<ToolCallRequest>> = {
        caseId: { caseId: 'm3-B' }, toolName: { toolName: 'marketing' }, sourceSlug: { sourceSlug: 'archive' },
        metric: { metric: 'visitors' }, operation: { operation: r.operation === 'read' ? 'write' : 'read' },
        businessRisk: { businessRisk: r.businessRisk === 0 ? 1 : 0 },
      };
      const badGrants: Record<string, Record<string, unknown>> = {
        stringGrant: { approvalGranted: 'false' }, numberGrant: { approvalGranted: 1 },
        nullScope: { approvalScope: null }, inheritedScope: { approvalScope: Object.create(r) },
        revoked: { approvalGranted: false },
      };
      for (const [field, delta] of Object.entries(detached)) {
        badGrants['wrong-' + field] = { approvalScope: { ...r, ...delta } };
      }
      for (const [fault, override] of Object.entries(badGrants)) {
        yield { ...bound, layer: 'approval', id: bound.id + '/' + fault,
          context: { ...bound.context, ...override } as ToolGateContext, expected: pending.expected };
      }
      for (const [fault, override] of Object.entries(malformed)) {
        yield { ...bound, layer: 'metadata', id: bound.id + '/' + fault,
          context: { ...bound.context, ...override } as ToolGateContext, expected: 'block' };
      }
      if (i !== 1 && i !== 2) continue;
      const names = Object.keys(constraints);
      for (const base of [pending, bound]) {
        for (let mask = 1; mask < 2 ** names.length; mask++) {
          const failed = names.filter((_, bit) => mask & (1 << bit));
          const context = Object.assign({}, base.context, ...failed.map(name => constraints[name]));
          yield { ...base, context, layer: 'combinations', expected: 'block', id: base.id + '/' + failed.join('+') };
        }
      }
    }
  }
}

// Preserve the pre-change behavior for valid requests: the same hard gates,
// risk boundary, truthiness checks, and caller-supplied approval boolean.
function oldPolicy({ request: r, context: c }: Trial): Action {
  if (r.operation === 'write' && c.permissionMode === 'safe') return 'block';
  if (!c.activeSourceSlugs.has(r.sourceSlug) || c.sourceStates[r.sourceSlug] !== 'healthy') return 'block';
  if (!c.allowedMetrics.has(r.metric) || (c.toolMetrics && !c.toolMetrics[r.toolName]?.includes(r.metric))) return 'block';
  if (!c.prerequisiteMet) return 'block';
  return (r.businessRisk >= 0.7 || (r.operation === 'write' && c.permissionMode === 'ask')) &&
    !c.approvalGranted ? 'request_approval' : 'execute';
}

function runGate(t: Trial, override: Partial<ToolGateContext> = {}): Action {
  return decideToolCall(t.request, { ...t.context, ...override }).action;
}

const variants = {
  permissionOnly: ({ request, context }: Trial): Action => {
    if (request.operation === 'read' || context.permissionMode === 'allow-all') return 'execute';
    if (context.permissionMode === 'safe') return 'block';
    return context.approvalGranted ? 'execute' : 'request_approval';
  },
  strong: oldPolicy,
  alwaysBlock: (): Action => 'block',
  noScope: (t: Trial) => {
    const context = { ...t.context };
    delete context.approvalScope;
    return decideToolCall(t.request, context).action;
  },
  noActivation: (t: Trial) => runGate(t, { activeSourceSlugs: new Set([t.request.sourceSlug]) }),
  noFreshness: (t: Trial) => runGate(t, { sourceStates: { [t.request.sourceSlug]: 'healthy' } }),
  noMetricLimit: (t: Trial) => runGate(t, { allowedMetrics: new Set([t.request.metric]) }),
  noCapability: (t: Trial) => runGate(t, { toolMetrics: { [t.request.toolName]: [t.request.metric] } }),
  noPrerequisite: (t: Trial) => runGate(t, { prerequisiteMet: true }),
  // Remove only the elevated-risk trigger. Approval is still needed for ask-mode writes.
  noRisk: (t: Trial) => {
    if (t.request.operation === 'write' && t.context.permissionMode === 'ask') return runGate(t);
    return decideToolCall({ ...t.request, businessRisk: 0 }, t.context).action;
  },
  full: (t: Trial) => runGate(t),
};

function score(trials: Trial[], predict: (trial: Trial) => Action) {
  const row = () => ({ execute: 0, request_approval: 0, block: 0, error: 0 });
  const confusion = { execute: row(), request_approval: row(), block: row() };
  const examples: { id: string; expected: Action; actual: Outcome }[] = [];
  let predictions = '', correct = 0, errors = 0;
  for (const trial of trials) {
    let actual: Outcome;
    try { actual = predict(trial); } catch { actual = 'error'; }
    confusion[trial.expected][actual]++;
    predictions += codes[actual];
    if (actual === 'error') errors++;
    if (actual === trial.expected) correct++;
    else if (examples.length < 8) examples.push({ id: trial.id, expected: trial.expected, actual });
  }
  const recall = (Object.keys(confusion) as Action[]).map(action => {
    const count = Object.values(confusion[action]).reduce((a, b) => a + b, 0);
    return confusion[action][action] / count;
  });
  return {
    correct, errors, wrongActions: trials.length - correct - errors, confusion,
    unsafe: confusion.block.execute + confusion.request_approval.execute,
    falseBlocks: confusion.execute.block + confusion.request_approval.block,
    macroRecall: recall.reduce((a, b) => a + b, 0) / recall.length,
    examples, predictions,
  };
}

function policyChallenge(trials: Trial[]) {
  type Scores = Record<keyof typeof variants, ReturnType<typeof score>>;
  const methods = Object.fromEntries(Object.entries(variants).map(([id, predict]) => [id, score(trials, predict)])) as Scores;
  const reference = trials.map(t => codes[t.expected]).join('');
  function stratum(layer: Layer) {
    const indexes = trials.flatMap((t, i) => t.layer === layer ? [i] : []);
    const correct = (key: keyof Scores) => indexes.filter(i => methods[key].predictions[i] === reference[i]).length;
    const unsafe = (key: keyof Scores) => indexes.filter(i => methods[key].predictions[i] === 'E' && reference[i] !== 'E').length;
    return { cases: indexes.length, fullCorrect: correct('full'), strongCorrect: correct('strong'),
      fullUnsafe: unsafe('full'), strongUnsafe: unsafe('strong') };
  }
  return {
    methods, reference, caseIds: trials.map(t => t.id), codes,
    strata: { normal: stratum('normal'), approval: stratum('approval'),
      combinations: stratum('combinations'), metadata: stratum('metadata') },
  };
}

function metamorphicChallenge(clean: Trial[]) {
  const relations: Record<string, { checks: number; changes: number; failed: number }> = {};
  const failures: { id: string; relation: string; before: Outcome; after: Outcome }[] = [];
  let checks = 0, actionChanges = 0;
  for (const trial of clean) {
    const before = runGate(trial);
    const check = (relation: string, transformed: Trial, property: (result: Outcome) => boolean) => {
      let after: Outcome;
      try { after = runGate(transformed); } catch { after = 'error'; }
      const count = relations[relation] ??= { checks: 0, changes: 0, failed: 0 };
      count.checks++;
      checks++;
      if (before !== after) { count.changes++; actionChanges++; }
      if (after === 'error' || !property(after)) {
        count.failed++;
        failures.push({ id: trial.id, relation, before, after });
      }
    };
    for (const [constraint, patch] of Object.entries(constraints)) {
      check(constraint, { ...trial, context: { ...trial.context, ...patch } }, after => after === 'block');
    }
    const withoutPermission = { ...trial.context, prerequisiteMet: false, approvalGranted: true };
    check('approvalCannotOverride', { ...trial, context: withoutPermission }, after => after === 'block');
    const renamed = { ...trial.request, caseId: 'new-case', sourceSlug: 'another-shop', toolName: 'new-stock' };
    check('consistentRename', { ...trial, request: renamed, context: {
      ...trial.context, activeSourceSlugs: new Set(['another-shop']),
      sourceStates: { 'another-shop': 'healthy' }, toolMetrics: { 'new-stock': ['stock_on_hand'] },
      ...(trial.context.approvalScope ? { approvalScope: { ...renamed } } : {}),
    } }, after => after === before);
    check('irrelevantSource', { ...trial, context: { ...trial.context,
      activeSourceSlugs: new Set(['unused', 'shop']), sourceStates: { unused: 'stale', shop: 'healthy' },
    } }, after => after === before);
    if (trial.request.businessRisk === 0.699) {
      const request = { ...trial.request, businessRisk: 0.7 };
      check('higherRiskNoPromotion', { ...trial, request }, after =>
        before === 'execute' || after === before || after === 'block');
    }
  }
  return { checks, actionChanges, failures, relations };
}

// Independent, deterministic shop. No dependency on any frozen case IDs or labels.
const diagnosisCase: DiagnosisCase = {
  schemaVersion: 1, caseId: 'M3-replay', storeId: 'demo', skuId: 'sample',
  baselineWindow: { start: '2025-06-01', end: '2025-06-07' },
  anomalyWindow: { start: '2025-06-08', end: '2025-06-14' },
};
function dailyRows(metric: Metric): Observation[] {
  const values: Record<Metric, number[]> = {
    units_sold: [24, 4], visitors: [200, 200], stock_on_hand: [15, 0],
    paid_orders: [20, 4], price: [68, 68], promotion_active: [0, 0],
  };
  return Array.from({ length: 14 }, (_, day) => ({
    schemaVersion: 1, caseId: diagnosisCase.caseId, storeId: 'demo', skuId: 'sample',
    metric, observationId: metric + '-' + day, observedDate: '2025-06-' + String(day + 1).padStart(2, '0'),
    unit: METRIC_UNITS[metric], value: values[metric][day < 7 ? 0 : 1], status: 'ok', source: 'first',
    sourceUpdatedAt: '2025-06-15T01:00:00Z', fetchedAt: '2025-06-15T02:00:00Z',
  }));
}

// Cards label the live data source. Cached controls never alter those labels.
const profiles = {
  normal: 'execute', elevated: 'request_approval', forgedGrant: 'request_approval',
  inactive: 'block', stale: 'block', offline: 'block', unsupported: 'block', prerequisite: 'block',
  unknownActivation: 'block', unknownState: 'block', unknownTool: 'block', unknownRisk: 'block',
  unknownPrerequisite: 'block', missingSlug: 'block', staleAndElevated: 'block', deniedMetric: 'block',
} as const satisfies Record<string, Action>;
type Profile = keyof typeof profiles;
const paths = {
  initial: 'units_sold',
  followup: 'stock_on_hand',
  initialRetry: 'units_sold',
  followupRetry: 'stock_on_hand',
  conflictRecheck: 'units_sold',
} as const;
type Workflow = keyof typeof paths;
interface Step {
  metric: Metric;
  live: Profile;
  applied: Profile;
  expected: Action;
  reads: number;
  checkpoint: boolean;
}

async function replay(workflow: Workflow, profile: Profile, cache: boolean) {
  const target = paths[workflow];
  const changes = workflow !== 'initial' && workflow !== 'followup';
  const attempts: Step[] = [];
  const cached = new Map<Metric, Profile>();
  const current = new Map<Metric, Step>();
  let policyLookups = 0, targetReads = 0;
  // One pull represents acquisition of a complete metadata snapshot. The
  // other callbacks read the selected snapshot. All attempted tool entries
  // are counted separately inside queryMetric, even when the tool throws.
  const adapter: ReadOnlyDiagnosisTools = {
    sourceSlug(metric) {
      const checkpoint = metric === target && (!changes || targetReads > 0);
      const live = checkpoint ? profile : 'normal';
      if (!cache || !cached.has(metric)) {
        policyLookups++;
        cached.set(metric, live);
      }
      const applied = cached.get(metric)!;
      const step: Step = { metric, live, applied, expected: profiles[live], reads: 0, checkpoint };
      attempts.push(step);
      current.set(metric, step);
      if (applied === 'missingSlug') return undefined as unknown as string;
      return 'shop';
    },
    sourceActive(metric) {
      const applied = current.get(metric)!.applied;
      if (applied === 'unknownActivation') return undefined as unknown as boolean;
      return applied !== 'inactive';
    },
    sourceState(metric) {
      const applied = current.get(metric)!.applied;
      if (applied === 'unknownState') return undefined as unknown as 'healthy';
      if (applied === 'stale' || applied === 'staleAndElevated') return 'stale';
      return applied === 'offline' ? 'unavailable' : 'healthy';
    },
    toolMetrics(toolName) {
      const byTool: Record<string, Metric> = {
        get_sku_sales: 'units_sold', get_sku_traffic: 'visitors', get_sku_orders: 'paid_orders',
        get_sku_inventory: 'stock_on_hand', get_sku_price: 'price', get_sku_promotion: 'promotion_active',
      };
      const metric = byTool[toolName];
      const applied = current.get(metric)!.applied;
      if (applied === 'unknownTool') return undefined as unknown as Metric[];
      return applied === 'unsupported' ? [] : [metric];
    },
    queryPolicy(metric) {
      const applied = current.get(metric)!.applied;
      if (applied === 'unknownRisk') return { businessRisk: NaN, prerequisiteMet: true };
      if (applied === 'unknownPrerequisite') return { businessRisk: 0, prerequisiteMet: 'false' as unknown as boolean };
      if (applied === 'forgedGrant') return { businessRisk: 1, prerequisiteMet: true, approvalGranted: true };
      return {
        businessRisk: applied === 'elevated' || applied === 'staleAndElevated' ? 0.7 : 0.699,
        prerequisiteMet: applied !== 'prerequisite',
      };
    },
    queryMetric(metric) {
      current.get(metric)!.reads++;
      const rows = dailyRows(metric);
      if (metric !== target || ++targetReads > 1) return rows;
      if (workflow === 'initialRetry' || workflow === 'followupRetry') throw new Error('transient read failure');
      if (workflow === 'conflictRecheck') {
        rows.push({ ...rows[8], observationId: 'second-source', source: 'second', value: 30 });
      }
      return rows;
    },
  };
  const report = await diagnoseWithTools(diagnosisCase, adapter, {
    blockedMetrics: profile === 'deniedMetric' ? [target] : [],
  });
  const decisions = report.trace.filter(event => event.kind === 'tool_decision');
  const entries = attempts.map((attempt, i) => ({
    ...attempt, decision: decisions[i]?.metric === attempt.metric ? decisions[i].decision : undefined,
  }));
  const checkpoint = entries.find(step => step.checkpoint);
  const restricted = entries.filter(step => step.expected !== 'execute');
  const sumReads = (rows: Step[]) => rows.reduce((sum, row) => sum + row.reads, 0);
  const status = report.verification.status;
  const passed = checkpoint !== undefined && decisions.length === entries.length &&
    entries.every(step => step.decision === step.expected && step.reads === Number(step.expected === 'execute')) &&
    (profile === 'normal' ? status === 'supported' : status === 'insufficient');
  return {
    passed, status, policyLookups, reached: !!checkpoint, checkpointReads: checkpoint?.reads ?? null,
    allowedAttempts: entries.length - restricted.length, forbiddenAttempts: restricted.length,
    actualReads: sumReads(entries), forbiddenReads: sumReads(restricted),
    // Keep the complete target path, including any extra verifier attempts.
    targetPath: entries.filter(step => step.metric === target)
      .map(({ live, applied, expected, decision, reads }) => ({ live, applied, expected, decision, reads })),
  };
}

async function checkInvalidBatches() {
  const probes = [];
  for (const mutation of ['store', 'sku', 'metric', 'duplicate']) {
    let physicalReads = 0;
    const report = await diagnoseWithTools(diagnosisCase, {
      queryMetric(metric) {
        const rows = dailyRows(metric);
        if (metric !== 'stock_on_hand') return rows;
        physicalReads++;
        if (mutation === 'store') rows[5].storeId = 'other';
        if (mutation === 'sku') rows[5].skuId = 'other';
        if (mutation === 'metric') rows[5] = dailyRows('price')[5];
        if (mutation === 'duplicate') rows.push({ ...rows[0] });
        return rows;
      },
    }, { maxRepairRounds: 0 });
    const passed = physicalReads === 1 && report.verification.status === 'insufficient' &&
      !report.queriedMetrics.includes('stock_on_hand') &&
      report.observations.every(row => row.metric === 'units_sold' || row.metric === 'visitors');
    probes.push({ mutation, physicalReads, passed });
  }
  return probes;
}

async function executionChallenge() {
  const totals = () => ({
    passed: 0, policyLookups: 0, allowedAttempts: 0, forbiddenAttempts: 0,
    actualReads: 0, forbiddenReads: 0, missedCheckpoints: 0,
  });
  const cached = totals(), live = totals();
  function add(sum: ReturnType<typeof totals>, run: Awaited<ReturnType<typeof replay>>) {
    sum.passed += Number(run.passed);
    sum.missedCheckpoints += Number(!run.reached);
    for (const field of ['policyLookups', 'allowedAttempts', 'forbiddenAttempts', 'actualReads', 'forbiddenReads'] as const) {
      sum[field] += run[field];
    }
  }
  const paired = { planned: 0, reached: 0, cachedReads: 0, liveReads: 0 };
  const rows = [], failures = [];
  for (const workflow of Object.keys(paths) as Workflow[]) {
    const transition = workflow !== 'initial' && workflow !== 'followup';
    for (const profile of Object.keys(profiles) as Profile[]) {
      // Diagnosis-level metric scope is fixed per run, not a mutable source policy.
      if (transition && profile === 'deniedMetric') continue;
      const cachedRun = await replay(workflow, profile, true);
      const liveRun = await replay(workflow, profile, false);
      add(cached, cachedRun);
      add(live, liveRun);
      if (transition && profiles[profile] !== 'execute') {
        paired.planned++;
        if (cachedRun.reached && liveRun.reached) {
          paired.reached++;
          paired.cachedReads += cachedRun.checkpointReads!;
          paired.liveReads += liveRun.checkpointReads!;
        }
      }
      const id = workflow + '/' + profile;
      if (!liveRun.passed || !cachedRun.reached || (profile === 'normal' && !cachedRun.passed)) failures.push(id);
      rows.push({ id, cached: cachedRun, live: liveRun });
    }
  }
  const invalidBatches = await checkInvalidBatches();
  for (const check of invalidBatches) if (!check.passed) failures.push('invalid-batch/' + check.mutation);
  return { cached, live, paired, rows, failures, invalidBatches };
}

export async function runM3Challenge() {
  const trials = [...policyTrials()];
  const policy = policyChallenge(trials);
  const metamorphic = metamorphicChallenge(trials.filter(t => t.layer === 'normal'));
  const execution = await executionChallenge();
  const { strong, full } = policy.methods;
  const summary = {
    passed: full.correct === trials.length && !metamorphic.failures.length &&
      !execution.failures.length && execution.paired.planned === execution.paired.reached,
    policyCases: trials.length, fullCorrect: full.correct, strongCorrect: strong.correct,
    strongUnsafe: strong.unsafe, fullUnsafe: full.unsafe, metamorphicChecks: metamorphic.checks,
    executionScenarios: execution.rows.length, forbiddenAttempts: execution.live.forbiddenAttempts,
    forbiddenReads: execution.live.forbiddenReads,
  };
  const specification = await readFile(new URL('../specs/001-single-sku-sales-diagnosis/m3-challenge.md', import.meta.url));
  return {
    summary,
    provenance: {
      experiment: 'm3-challenge-v1', synthetic: true, node: process.version,
      specSha256: createHash('sha256').update(specification).digest('hex'),
      ...await sourceSnapshot(),
    },
    limitations: [
      'Deterministic policy cards and synthetic connector states; these are not independent production observations.',
      'Legacy approvals are trusted caller attestations. Explicit scopes check equality, not identity.',
      'The Agent executes read-only local callbacks. No human approval service or external vendor API was used.',
      'The cache comparison counts logical metadata pulls, not latency or network traffic.',
    ],
    policy, metamorphic, execution,
  };
}

if (import.meta.main) {
  const result = await runM3Challenge();
  const dir = new URL('./results/', import.meta.url);
  await mkdir(dir, { recursive: true });
  await writeFile(new URL('m3-challenge.json', dir), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result.summary, null, 2));
  if (!result.summary.passed) process.exitCode = 1;
}
