import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {createReviewDrafts,transferPlan} from '../web/supplements.js';

test('R338: the manual exercise and cross-window tests start from the same controlled two missing dates',()=>{
  const sample=JSON.parse(readFileSync('examples/two-price-gaps.json','utf8'));
  const original=JSON.parse(readFileSync('data/rehearsal/gap.json','utf8'));
  assert.equal(sample.synthetic,true);
  assert.notEqual(sample.diagnosisCase.caseId,original.diagnosisCase.caseId);
  assert.ok(sample.observations.every((x:any)=>x.caseId===sample.diagnosisCase.caseId));
  const row=(data:any)=>data.observations.filter((x:any)=>x.metric==='price'&&x.value===null&&x.status==='missing')
    .map((x:any)=>x.observedDate).sort();
  assert.deepEqual(row(sample),['2024-11-04','2024-11-05']);
  assert.deepEqual(row(original),['2024-11-04']);
});

const parent={runId:'run-'+('0'.repeat(8))+'-0000-4000-8000-000000000001',inputVersion:'a'.repeat(64),
  storeId:'s',skuId:'p',caseId:'c'};
const day='2025-01-02';
const slot=(metric='price',observedDate=day)=>({metric,observedDate});
const child={...parent,runId:parent.runId.slice(0,-1)+'2',inputVersion:'b'.repeat(64),parentRunId:parent.runId,revisionNumber:1,
  status:'completed',report:{revision:{parentRunId:parent.runId,parentVersion:parent.inputVersion,sequence:1,changes:[slot()]}},
  supplementPlan:{slots:[slot('price','2025-01-03'),slot('visitors')]}};
const draft={source:'甲点的 0',updated:'2025-01-04T08:00',fetched:'2025-01-04T09:00',
  entries:{'2025-01-02|price':'123','2025-01-03|price':'0','2025-01-02|promotion_active':'0'}};

test('R330–331: clean up only a completed, directly linked and acknowledged child matching this draft generation',()=>{
  const d=createReviewDrafts();
  d.save(parent,draft);
  const mark=d.mark(parent);
  assert.ok(mark);
  assert.ok(d.accept(parent,mark,child));
  assert.ok(d.accept(parent,mark,child));
  d.save(parent,structuredClone(draft));
  for(const different of [{inputVersion:'c'.repeat(64)},{runId:parent.runId},{parentRunId:'other'},
      {storeId:'elsewhere'},{skuId:'other'},{caseId:'other'},{revisionNumber:3},
      {status:'failed'},{status:'queued'},{status:'running'},{status:'cancelled'},
      {report:{revision:{...child.report.revision,parentVersion:'c'.repeat(64)}}},{report:{}}]){
    assert.equal(d.complete({...child,...different}),false);
    assert.deepEqual(d.get(parent),draft);
  }
  assert.deepEqual(d.parent({...child,status:'failed'}),{runId:parent.runId,inputVersion:parent.inputVersion});
  assert.equal(d.parent({...child,inputVersion:'c'.repeat(64),status:'failed'}),null);
  assert.ok(d.complete(child));
  assert.equal(d.has(parent),false);
  assert.equal(d.complete(child),false);
});

test('R330–331: late receipt cannot erase a newer draft, even after editing back to an identical value or eviction',()=>{
  for(const edit of ['change','clear','evict']){
    const d=createReviewDrafts();
    d.save(parent,draft);
    const before=d.mark(parent);
    if(edit==='clear')d.forget(parent);
    if(edit==='change')d.save(parent,{...draft,source:'甲点修改'});
    if(edit==='evict')for(let i=0;i<21;i++)d.save({...parent,runId:'r'+i},draft);
    d.save(parent,draft);
    assert.notEqual(d.mark(parent),before);
    assert.equal(d.accept(parent,before,child),false);
    assert.equal(d.complete(child),false);
    assert.equal(d.parent({...child,status:'cancelled'}),null);
    assert.deepEqual(d.get(parent),draft);
  }
});

test('R335–336: use the date and metric, never carry changed or hidden slots, and preserve original zero and time',()=>{
  const m=transferPlan(parent,draft,child);
  assert.deepEqual(m?.next,{...draft,entries:{'2025-01-03|price':'0'}});
  assert.deepEqual(m?.items.map(x=>[x.key,x.status]),[
    ['2025-01-02|price','changed'],['2025-01-03|price','open'],['2025-01-02|promotion_active','unavailable']]);
  assert.deepEqual(transferPlan(parent,draft,{...child,supplementPlan:{slots:[slot('visitors'),slot(),slot('price','2025-01-03')]}}),m);
  assert.equal(transferPlan(parent,draft,{...child,supplementPlan:{slots:[]}})?.next,null);
  assert.deepEqual(transferPlan(parent,draft,{...child,successorRunId:'another'})?.next,null);
  for(const invalid of [{inputVersion:'other'},{runId:child.runId},{caseId:'other'},{skuId:'other'},{storeId:'else'},{revisionNumber:1}])
    assert.equal(transferPlan({...parent,...invalid},draft,child),null);
  for(const invalid of [{status:'running'},{revisionNumber:2},{parentRunId:'other'},{inputVersion:parent.inputVersion}])
    assert.equal(transferPlan(parent,draft,{...child,...invalid}),null);
});

test('R343: completion also needs a one-for-one match with the previewed date/metric set',()=>{
  const items=createReviewDrafts();
  items.save(parent,draft);
  assert.ok(items.accept(parent,items.mark(parent),child,[slot(),slot('visitors')]));
  assert.equal(items.complete(child),false);
  const withChanges=(changes:unknown[])=>({...child,report:{revision:{...child.report.revision,changes}}});
  assert.equal(items.complete(withChanges([slot(),slot()])),false);
  assert.equal(items.complete(withChanges([slot(),slot('visitors','2025-01-04')])),false);
  assert.equal(items.complete(withChanges([slot('visitors'),slot()])),true);
});
