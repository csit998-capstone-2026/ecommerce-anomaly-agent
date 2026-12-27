import assert from 'node:assert/strict';
import {test} from 'node:test';
import {hash} from 'node:crypto';
import {localTokenizer} from '../src/experiments/replay.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {casesFor} from '../scripts/market/generate.ts';
import {noteData,renderNote,demoNote} from '../scripts/review-questions.ts';

const count=await localTokenizer();
async function source(n=5,budget=1024){
  const {input}=casesFor('confirmation',1)[n]!;
  const inputVersion=versionOf(input);
  const report=await diagnoseWithTools(input.diagnosisCase,createSnapshotReadTools(input,inputVersion),{
    synthetic:true,provenance:input.provenance,contextTokenCounter:count,contextWindowTokens:15360+budget});
  return {...report,runId:'run-00000000-0000-0000-0000-000000000001',inputVersion};
}

test('only scoped evidence enters the offline source and omitted counter-evidence stays explicit',async()=>{
  const original=await source();
  const doc=noteData(original,count);
  assert.equal(doc.cards.length,6);
  const view=doc.cards[0]!.views.find(r=>r.budget===32)!;
  assert.deepEqual(view.opposition,['conversion_decline']);assert.equal(view.upgrade,64);
  assert.equal(view.counterExtra,21);assert.equal(doc.cards[0]!.views[4]!.counterExtra,0);
  assert.equal(view.extra,0);assert.equal(view.tokens,24);
  assert.equal(view.added.length,1);
  assert.equal(doc.cards[0]!.views[0]!.extra,24);
  assert.ok(doc.points.every(p=>original.observations[p.row-1]?.observedDate===p.day));
  const html=renderNote(doc);
  for(const id of [original.diagnosisCase.caseId,original.observations[0]!.source,original.observations[1]!.observationId]){
    assert.ok(!html.includes(id),id);
  }
  const sealed=noteData(await source(5,32),count);
  assert.equal(sealed.cards[0]!.gaps[1],'hidden');
  assert.equal(sealed.cards[0]!.views[5]!.extra,null);
  assert.ok(!Object.keys(sealed.facts).some(key=>key.startsWith('ev-conversion')));
  assert.equal(noteData(await source(3),count).cards[0]!.gaps[1],'unread');
  const none=noteData(await source(0),count);
  assert.equal(none.screened,true);assert.deepEqual(none.points,[]);
  assert.deepEqual(Object.keys(none.facts),[]);
});

test('the example has no fabricated run ID and an inert payload even with replacement syntax and closing tags',async()=>{
  const doc=await demoNote();
  assert.equal(doc.task,null);assert.equal(doc.example,true);
  doc.sku="</script><script>evil()</script> $& $' @@";
  const text=renderNote(doc);
  assert.equal([...text.matchAll(/<script>/g)].length,1);
  assert.ok(!text.includes(doc.sku)&&!text.includes('@@SCRIPT@@'));
  const script=text.split('<script>')[1]!.split('</script>')[0]!;
  assert.ok(text.includes("script-src 'sha256-"+hash('sha256',script,'base64')+"'"));
  assert.match(text,/default-src 'none'/);
});
