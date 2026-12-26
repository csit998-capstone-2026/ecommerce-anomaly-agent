import { readFile } from 'node:fs/promises';
import { hash } from 'node:crypto';
import { sourceSnapshot } from '../../eval/source-snapshot.ts';

const project = new URL('../../', import.meta.url);
const sources = ['m12-challenge', 'token-audit', 'm3-challenge', 'm45-challenge',
  'scenario-shift-first', 'scenario-shift', 'uci-replay', 'supply-challenge',
  'independent-review-first', 'order-check'] as const;
const m12Files = ['eval/m12-challenge.ts', 'src/algorithms/scheduler.ts', 'src/agent/task-executor.ts',
  'src/algorithms/context-budget.ts', 'specs/001-single-sku-sales-diagnosis/m12-challenge.md'];

function requireMatch(condition: unknown) {
  if (!condition) throw Error('Incomplete or mismatched comparison');
}

/** Read fixed files on demand. This route never returns raw examples, plans, or answer keys. */
export async function extendedReview() {
  const [files, live, hashes] = await Promise.all([
    Promise.all(sources.map(async (name) =>
      JSON.parse(await readFile(new URL('eval/results/' + name + '.json', project), 'utf8')))),
    sourceSnapshot(),
    Promise.all(m12Files.map(async (file) => hash('sha256', await readFile(new URL(file, project))))),
  ]);
  const [graphs, tokens, policy, commerce, first, shift, uci, supply, ledgerFirst, ledger] = files;
  requireMatch(ledgerFirst.provenance.synthetic === true && ledger.synthetic === true &&
    ledgerFirst.provenance.inputsSha256 === ledger.inputsSha256 && ledger.on.cases === ledger.cases.length &&
    ledger.off.cases === ledger.on.cases && ledgerFirst.summary.on.cases === ledger.on.cases);
  const liveHash = live.sourceSha256;
  const sourceCurrent = [tokens.source, policy.provenance, commerce.environment, shift.provenance,
    uci.environment, supply.source, ledger.source].every(s => s.sourceSha256 === liveHash) &&
    m12Files.every((file,i)=>graphs.sourceHashes[file] === hashes[i]);

  requireMatch(graphs.synthetic === true && tokens.synthetic === true && commerce.synthetic === true &&
    [policy,first,shift].every(x => x.provenance.synthetic === true) && supply.synthetic === true);
  requireMatch(uci.synthetic === false && uci.hasCauseLabels === false &&
    uci.datasetVersion === 'uci-online-retail-daily-v1' && uci.caseCount === uci.cases.length);
  requireMatch(['inputSha256','referenceSha256','specSha256'].every(k =>
    /^[0-9a-f]{64}$/.test(first.provenance[k]) && first.provenance[k] === shift.provenance[k]));
  requireMatch(first.summary.cases === shift.summary.cases && first.cases.length === first.summary.cases &&
    shift.cases.length === shift.summary.cases);
  const primary = graphs.m1.primary;
  const counted = tokens.cl100k_base;
  const paired = policy.execution.paired;
  const { module4, module5, counts } = commerce;
  const pairs = commerce.pairedQueries.fixedSalesGate;
  const initial = first.summary.methods.default;
  const current = shift.summary.methods.default;
  requireMatch(primary.local.cases === primary.restart.cases && primary.local.cases === primary.fixed.cases &&
    tokens.dataset === commerce.datasetVersion && counted.count === counted.cases.length &&
    policy.summary.policyCases === policy.policy.caseIds.length && paired.reached <= paired.planned &&
    commerce.caseCount === commerce.cases.length && pairs.fewer+pairs.more+pairs.same === commerce.caseCount &&
    pairs.perCaseDifference95.length === 2 && supply.totals.combined.cases === supply.rows.length &&
    supply.totals.pre.cases === supply.rows.length);
  const metrics = {
    ledger: {n:ledger.on.cases,initial:ledger.off.correct,current:ledger.on.correct,previous:ledger.off.wrongStrong,
      unsafe:ledger.on.wrongStrong,remaining:ledger.on.falseAbstentions,beforeReads:ledger.off.queries,reads:ledger.on.queries},
    m1: {cases:primary.local.cases,restart:primary.restart.calls,local:primary.local.calls,fixed:primary.fixed.calls},
    m2: {cases:counted.count,exceeded:counted.estimate.overflows,corrected:counted.counted.overflows,
      fifo:counted.fifo.retained,retained:counted.counted.retained,available:counted.required},
    m3: {paired:paired.reached,cached:paired.cachedReads,live:paired.liveReads,
      cases:policy.summary.policyCases,correct:policy.summary.fullCorrect,strong:policy.summary.strongCorrect},
    m4: {ordered:counts.orderedMixed,untimed:module4.withoutTemporal.mixedFirst,full:module4.full.mixedFirst,
      simple:module4.onsetThenPriority.mixedFirst,found:module4.full.mixedTop2,all:counts.mixedLabels,
      simpleFound:module4.onsetThenPriority.mixedTop2},
    m5: {cases:commerce.caseCount,fixed:module5.fixedSalesGate.queries,targeted:module5.targeted.queries,
      fewer:pairs.fewer,same:pairs.same,more:pairs.more,interval:pairs.perCaseDifference95},
    shift: {count:current.cases,initialCorrect:initial.correct,initialUnsafe:initial.wrongStrong,
      currentCorrect:current.correct,currentUnsafe:current.wrongStrong,ordered:current.orderedCases,
      first:current.orderedFirstHits,both:current.orderedHits},
    supply: {count:supply.rows.length,before:supply.totals.pre.unsafe,after:supply.totals.combined.unsafe},
    replay: {count:uci.caseCount,threshold:uci.metrics.thresholdReached,unjustified:uci.metrics.unsupportedAssertions,
      withheld:uci.metrics.withheld},
  };
  for (const row of Object.values(metrics)) {
    for (const [key,value] of Object.entries(row)) {
      requireMatch(key === 'interval' ? Array.isArray(value) && value.every(Number.isFinite)
        : Number.isSafeInteger(value) && value >= 0);
    }
  }
  const {replay,...synthetic} = metrics;
  return { synthetic:true,sourceCurrent,liveHash,...synthetic,
    publicReplay:{synthetic:false,hasCauseLabels:false,...replay} };
}
