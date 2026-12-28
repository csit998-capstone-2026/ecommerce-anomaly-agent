import {test} from 'node:test';
import assert from 'node:assert/strict';
import {selection} from '../scripts/workbench-study.ts';
import {coverage,compareDesk,observe} from '../scripts/visitor-coverage.ts';
import {visitorSheet} from '../web/review-sheet.js';

test('R537,R541: a repeated GET and a sharing session never count as extra eligible reports',async()=>{
  const sample=(await selection()).map((c,i)=>({...c,items:c.items.slice(0,[26,4,2][i])}));
  const first=await coverage(sample),again=await coverage(sample.map(s=>({...s,items:s.items.toReversed()})));
  assert.deepEqual(first.groups,again.groups);
  assert.deepEqual(first.groups.map(g=>[g.family,g.tasks,g.checkedViews]),
    [['market',26,52],['historical',4,8],['public',2,4]]);
  for(const g of first.groups){
    const all=Object.values(g.byReason).reduce((a,b)=>a+b,0);
    assert.equal(all,g.tasks);
    assert.ok(g.ready>=g.surplus);
    assert.equal(g.byReason.ready??0,g.ready);
    assert.equal(g.reads,first.desk.groups.find(d=>d.family===g.family)!.totals.reads);
  }
  assert.ok(first.groups[0]!.ready>0);
  assert.equal(first.groups[2]!.ready,0);
  assert.doesNotThrow(()=>compareDesk(first.desk,structuredClone(first.desk)));
  for(const apply of [
    (d:any)=>d.totals.reads++,
    (d:any)=>d.groups[0].batches.pop(),
    (d:any)=>d.groups[0].batches.reverse(),
    (d:any)=>d.groups[1].totals.receipts--
  ]){
    const copy=structuredClone(first.desk);apply(copy);
    assert.throws(()=>compareDesk(first.desk,copy));
  }
});

test('R537: invalid evidence and hidden estimates cannot enter coverage, even if the page would be closed',async()=>{
  const market=(await selection())[0]!;
  const sample=[{...market,items:market.items.slice(0,2)}];
  let last:any;
  await coverage(sample,async (url,init)=>{
    const response=await fetch(url,init);
    if(init?.method==='GET'&&/\/api\/runs\/run-[\da-f-]+$/.test(String(url))){
      const data=await response.clone().json();
      if(data.status==='completed')last=data;
    }
    return response;
  });
  assert.ok(last);
  assert.throws(()=>observe({...last,inputVersion:'missing'}));
  const invalid=structuredClone(last);
  invalid.progress.reads++;
  assert.throws(()=>observe(invalid));
  const original=structuredClone(last);
  assert.throws(()=>observe(last,(board:any,level:number)=>{
    board.series.reverse();
    return visitorSheet(board,level);
  }));
  assert.deepEqual(last,original);
  assert.throws(()=>observe(last,()=>({status:'not_read',metric:'visitors',estimate:0})));
  assert.throws(()=>observe(last,(board:any,level:number)=>({...visitorSheet(board,level),status:'ready',additions:1000})));
});
