import assert from 'node:assert/strict';
import test from 'node:test';
import {access} from 'node:fs/promises';
import {selection} from '../scripts/workbench-study.ts';
import {verifyPair,questions} from '../scripts/local-parity/compare.ts';
import {comparePaths,verifyReceipt} from '../scripts/local-parity/run.ts';

test('L23–28: compare a copied disconnected file with both HTTP modes and retry both downloads offline',async()=>{
  const samples=(await selection()).map(g=>({...g,items:g.items.slice(0,2)}));
  const fixtures:any[]=[];
  const result=await comparePaths(samples,{probe:x=>fixtures.push(x)});
  const c=result.totals;
  assert.equal(c.pairs,6);
  assert.equal(c.reopens,12);
  assert.equal(c.confirmations,12);
  assert.equal(c.rejectedOrigins,12);
  assert.equal(c.rejectedReports,6);
  assert.equal(c.questions,6*8);
  assert.equal(c.questions,questions.length*c.pairs);
  assert.ok(c.reads>c.pairs&&c.references>0&&c.selectedRows>0);
  assert.ok(c.estimatedTokens!==c.countedTokens);
  assert.equal(result.groups.length,3);
  assert.equal(fixtures.length,6);
  assert.deepEqual(result.http.map(r=>r.reads),[c.reads,c.reads]);
  verifyReceipt(result,samples.map(g=>[g.family,g.items.length]));
  for(const change of [
    x=>x.totals.pairs++,x=>x.groups.pop(),x=>x.groups[0].chains.pop(),
    x=>x.http[1].reads++,x=>x.http[0].completed--,x=>x.totals.questions++,
    x=>x.groups[0].chains[0]='lost',x=>x.groups[2].totals.rejectedReports--
  ] as ((x:any)=>void)[]){
    const r=structuredClone(result);change(r);
    assert.throws(()=>verifyReceipt(r,samples.map(g=>[g.family,g.items.length])),String(change));
  }
  const datum=fixtures.find(d=>d.file.live.rows.length&&d.file.live.answers.some((v:any)=>v.topic));
  assert.ok(datum);
  const original=verifyPair(datum);
  assert.equal(original.totals.questions,8);
  const action=[
    x=>x.file.live.view.reason='altered',x=>x.file.report.context.estimatedTokens++,
    x=>x.file.report.queriedMetrics.pop(),x=>x.file.live.rows[0][1][0].value=-84,
    x=>x.file.live.rows[0][1][0].stale=!x.file.live.rows[0][1][0].stale,
    x=>x.file.live.answers[1].answer='wrong',x=>x.file.live.answers.find((a:any)=>a.topic).topic.runId=x.c.report.runId,
    x=>x.file.live.answers[0].referenceIds.push('unknown'),x=>x.file.progress.pop(),
    x=>x.file.saved.view.summary=null,x=>x.file.counter.answers.shift(),x=>x.file.counter.rows.pop(),
    x=>x.h.report.trace[0].detail='new',x=>x.c.report.recommendation='changed',x=>x.c.answers[0].inputVersion='0'.repeat(64),
    x=>x.c.report.trace.find((e:any)=>e.kind==='context').step++,x=>x.file.confirmed=false,
    x=>x.file.rejected=false,x=>x.file.counter.badOrigin=false,x=>x.file.saved.progress.push({kind:'repair'})
  ] as ((x:any)=>void)[];
  for(const mutate of action){
    const check=structuredClone(datum);
    mutate(check);
    assert.throws(()=>verifyPair(check),String(mutate));
  }
  await access('offline/diagnose.html');
});
