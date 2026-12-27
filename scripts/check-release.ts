import {fileURLToPath} from 'node:url';
import {isolated,runStage,snapshot} from './verify-clean.ts';

// These are read-only checks. Timing samples and first observations are not regenerated.
export const checks=[
  ['scripts/check-public-versions.ts'],
  ['scripts/market-study.ts','--check'],
  ['scripts/market-http.ts','--reproduce'],
  ['scripts/workbench-study.ts','--check'],
  ['scripts/visitor-study.ts','--check'],
  ['scripts/visitor-coverage.ts','--check'],
  ['scripts/inflight-recovery.ts','--check'],
  ['scripts/fixed-study.ts','--check'],
  ['scripts/fixed-demo.ts','--check'],
  ['scripts/sales-mix-study.ts','--check'],
  ['scripts/runtime-comparison.ts','--check'],
  ['scripts/barrier-study.ts','--check'],
  ['scripts/chain-study.ts','--check'],
  ['scripts/question-study.ts','--check'],
  ['scripts/value-study.ts','--check'],
  ['scripts/review-values.ts','--check'],
  ['scripts/source-study.ts','--check'],
  ['scripts/source-demo.ts','--check'],
  ['scripts/direction-study.ts','--check'],
  ['scripts/direction-display.ts','--check'],
  ['scripts/post-reader.ts','--check'],
  ['scripts/standalone-site.ts','--check'],
  ['scripts/local-parity-study.ts','--check'],
  ['scripts/compact-study.ts','--check'],
  ['scripts/revision-study.ts','--check'],
  ['scripts/stock-report.ts','--check'],
  ['scripts/retail-display.ts','--check'],
  ['scripts/desk-origin/replay.ts','--check'],
  ['scripts/desk-contention.ts','--check'],
  ['scripts/copy-study.ts','--check'],
  ['scripts/ledger-publication.ts','--check'],
  ['scripts/retry-study.ts','--check'],
  ['scripts/retry-audit.ts','--check'],
  ['scripts/retry-display.ts','--check'],
  ['scripts/round-study.ts','--check'],
  ['scripts/allocation-study.ts','--check'],
  ['scripts/round-http.ts','--check'],
  ['scripts/round-reader.ts','--check'],
  // This also replays the 240-store HTTP run. Reuse the same distinct tasks.
  ['scripts/round-preservation.ts','--reproduce'],
  ['scripts/review-questions.ts','--check'],
  ['scripts/check-rehearsal.ts','--historical'],
  ['scripts/check-rehearsal.ts'],
  ['scripts/operator-records.ts','--check'],
  ['scripts/attempt-consistency.ts','--check'],
  ['scripts/operator-roundtrip-reference.ts','--reproduce'],
  ...['confirmation','check-operator','export-walkthrough','defense-board',
    'count-study','price-study','gap-study','invariance-study','repair-study',
    'weekday-study','completion-study','sensitivity-study','focused-study','packet-study',
    'paired-routing-study','onset-study','onset-sweep-study','concurrency-study'
  ].map(name=>['scripts/'+name+'.ts','--check']),
];

export async function checkDelivery(dir:string,run=runStage){
  for(const args of checks)await run(dir,args.join(' '),args);
}

if(import.meta.main){
  if(process.argv.length!==2)throw Error('Usage: node scripts/check-release.ts');
  await isolated(fileURLToPath(new URL('../',import.meta.url)),async(dir,id)=>{
    console.log('Release evidence',id);
    await checkDelivery(dir);
    if(await snapshot(dir)!==id)throw Error('Verification unexpectedly edited one or more input files');
  });
  console.log(checks.length,'delivery checks passed. Inputs intact.');
}
