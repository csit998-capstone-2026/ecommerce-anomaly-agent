import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compareReports,fromLedger} from '../scripts/service-replay.ts';

const bytes=readFileSync('eval/archive/operator-interrupted.ndjson');
const [header,...waves]=bytes.toString().trimEnd().split('\n').map(x=>JSON.parse(x));
const encode=(...items:unknown[])=>Buffer.from(items.map(x=>JSON.stringify(x)).join('\n')+'\n');

test('R409: compare all sources separately including a consistently wrong response in an otherwise repeatable trial',()=>{
  const data=fromLedger(bytes),ref=structuredClone(data);
  assert.equal(ref.length,13);
  assert.ok(ref.every(x=>/^[a-f0-9]{64}$/.test(x.report)&&x.reads>=2&&x.reads<=6));
  assert.deepEqual(compareReports(ref,bytes,true),{reports:13,matching:13,sameReads:13});
  const wrong=waves.map(x=>x.source===5?{...x,result:'f'.repeat(64)}:x);
  assert.throws(()=>compareReports(ref,encode(header,...wrong),true));
  assert.deepEqual(compareReports(ref,encode(header,...wrong),false),{reports:13,matching:12,sameReads:13});
  assert.throws(()=>compareReports(ref,encode(header,...waves.slice(0,12)),false));
  assert.throws(()=>compareReports(ref.slice(1),bytes,false));
  const rotated=structuredClone(ref);rotated.reverse();
  assert.throws(()=>compareReports(rotated,bytes,false));
});
test('R409–410: audit the actual tool counts, not just report equality or cumulative HTTP totals',()=>{
  const ref=fromLedger(bytes);
  const corrupt=structuredClone(waves);corrupt[70].adapters++;
  assert.throws(()=>fromLedger(encode(header,...corrupt)));
  const drift=structuredClone(waves);drift[45].result='0'.repeat(64);
  assert.throws(()=>fromLedger(encode(header,...drift)));
  const altered=structuredClone(ref);
  const row=altered[3]!;
  row.reads=row.reads===2?3:2;
  assert.deepEqual(compareReports(altered,bytes,false),{reports:13,matching:13,sameReads:12});
  assert.throws(()=>compareReports(altered,bytes,true));
  const skipped=structuredClone(waves);skipped.splice(20,1);
  assert.throws(()=>fromLedger(encode(header,...skipped)));
  assert.throws(()=>fromLedger(encode({...header,sources:header.sources.toReversed()},...waves)));
});
