import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {salesReader,postModule,exercise} from '../scripts/post-reader.ts';
import {readPrior,readLater} from '../scripts/recheck/files.js';
import {reviewSales} from '../scripts/recheck/sales.js';
test('W08/W10: the same published synthetic flask from round one gets two distinct follow-up weeks',async()=>{
  const example=await exercise();
  const {data}=JSON.parse(await readFile('examples/saved-round.json','utf8'));
  const ref=readPrior(example.report);
  assert.deepEqual(JSON.parse(example.report),data.rows[1].report);
  assert.equal(ref.synthetic,true);
  assert.equal(example.daily,await readFile('examples/store-after.csv','utf8'));
  const later=readLater(example.daily,ref);
  const outcome=reviewSales(ref,later.counts,ref.first,later.end,'2026-03-08');
  assert.equal(outcome.status,'fragile');assert.equal(outcome.total,781n);
  assert.deepEqual(outcome.weeks[0].flips,['2026-02-18']);assert.equal(outcome.weeks[1].total,397n);
  assert.equal(reviewSales(ref,later.counts,'2026-02-22',later.end,'2026-03-08').status,'steady');
  assert.equal(later.checked,1);assert.ok(later.others>0);
  await assert.rejects(exercise(example.daily.replace('108','111')));
});
test('W09/W10: both views are derived from the same parser, sample and decision code, without persistent writes',async()=>{
  const html=await salesReader(),live=await postModule();
  assert.equal(html,await readFile('offline/sales-review.html','utf8'));
  assert.ok((await readFile('scripts/followup/ui/bridge.js','utf8')).includes(live));
  for(const code of [html,live]){
    assert.doesNotMatch(code,/localStorage|sessionStorage|indexedDB|eval\(|\.innerHTML\s*=|document\.write|new Function\(/);
    assert.match(code,/不预测后续销量/);
    assert.match(code,/不会自动办结/);
    assert.match(code,/按计划核对下一周/);
    assert.doesNotMatch(code,/retail-confirmation|4,653|49\.2%/);
    assert.ok(code.includes('function reviewSales(')&&code.includes('function readLater('));
  }
  assert.ok(Buffer.byteLength(html)<370000);
  assert.match(html,/connect-src 'none'/);assert.doesNotMatch(html,/\bfetch\s*\(|\bimport\s+\{|https?:\/\/(?!www.w3.org)/);
});
