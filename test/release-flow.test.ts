import {test} from 'node:test';
import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import {checkDelivery,checks} from '../scripts/check-release.ts';

test('delivery verification covers all five mechanisms, archived results and both offline views',async()=>{
  const calls:string[][]=[];
  await checkDelivery('.',async(dir,_name,args)=>{assert.equal(dir,'.');calls.push(args)});
  assert.deepEqual(calls,checks);
  for(const [path,...args] of calls){
    await access(path);
    assert.ok(args.every(v=>['--check','--historical','--reproduce'].includes(v)));
    if(path.includes('-study.ts'))assert.deepEqual(args,['--check']);
  }
  const names=calls.map(([f])=>f);
  for(const id of ['check-public-versions','standalone-site','local-parity-study','compact-study','revision-study','stock-report','operator-records','attempt-consistency','fixed-study','fixed-demo','visitor-study','visitor-coverage','value-study','review-values','source-study','source-demo','direction-study','direction-display','workbench-study','question-study','review-questions','chain-study','barrier-study','runtime-comparison','market-study','market-http','sales-mix-study','check-operator','repair-study','packet-study','paired-routing-study',
    'count-study','gap-study','concurrency-study','operator-roundtrip-reference','check-rehearsal',
    'export-walkthrough','defense-board'])assert.ok(names.includes('scripts/'+id+'.ts'),id);
  assert.equal(new Set(calls.map(c=>c.join(' '))).size,calls.length);
  for(const command of ['scripts/check-rehearsal.ts --historical','scripts/check-rehearsal.ts',
    'scripts/operator-records.ts --check','scripts/fixed-study.ts --check','scripts/fixed-demo.ts --check',
    'scripts/visitor-study.ts --check','scripts/visitor-coverage.ts --check','scripts/inflight-recovery.ts --check',
    'scripts/standalone-site.ts --check','scripts/local-parity-study.ts --check','scripts/compact-study.ts --check','scripts/revision-study.ts --check',
    'scripts/desk-origin/replay.ts --check','scripts/post-reader.ts --check','scripts/retail-display.ts --check',
    'scripts/desk-contention.ts --check','scripts/copy-study.ts --check','scripts/ledger-publication.ts --check',
    'scripts/retry-study.ts --check','scripts/retry-audit.ts --check','scripts/retry-display.ts --check',
    'scripts/round-study.ts --check','scripts/allocation-study.ts --check','scripts/round-http.ts --check',
    'scripts/round-reader.ts --check','scripts/round-preservation.ts --reproduce'])
    assert.ok(calls.find(c=>c.join(' ')===command),command);
});
test('a malformed study prevents any subsequent success message',async()=>{
  let n=0;
  await assert.rejects(checkDelivery('.',async()=>{if(++n===3)throw Error('invalid study')}),/invalid study/);
  assert.equal(n,3);
});
