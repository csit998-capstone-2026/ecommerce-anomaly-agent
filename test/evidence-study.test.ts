import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measureSelection, compareEvidence, evidenceSummary, budgets } from '../scripts/evidence-study.ts';
import { diagnoseFixture } from '../src/agent/diagnose.ts';
import { makeFixture } from '../src/data/fixtures.ts';

test('evidence study measures the selected text itself and detects overflows, forged and duplicate citations',async()=>{
  const report=await diagnoseFixture(makeFixture('stockout',0));
  const evidence=report.evidence[0]!;
  const item={...report.context.items[0]!,id:evidence.evidenceId,text:evidence.explanation,mode:'summary' as const,estimatedTokens:1};
  const row=measureSelection(report,[item],5,()=>7);
  assert.equal(row.overflow,true);
  assert.equal(row.tokens,7);
  assert.throws(()=>measureSelection(report,[item,item],5,()=>1));
  assert.throws(()=>measureSelection(report,[{...item,text:'made up'}],5,()=>1));
  assert.throws(()=>measureSelection(report,[{...item,id:'elsewhere'}],5,()=>1));
});

test('evidence study scores all budgets on the exact same diagnosis and no-evidence conditions have explicit denominators',async()=>{
  const report=await diagnoseFixture(makeFixture('stockout',0));
  const rows=compareEvidence(report,'trial',()=>1);
  assert.deepEqual(rows.map(x=>x.budget),[...budgets]);
  const empty=compareEvidence({...report,evidence:[]},'empty',()=>1);
  const total=evidenceSummary([...rows,...empty]);
  assert.equal(total.cases,2);
  assert.equal(total.pooled.n,10);
  assert.equal(total.pooled.empty,5);
  assert.equal(total.pooled.eligibleLead,5);
  assert.equal(total.pooled.report.lead,5);
  assert.equal(total.pooled.report.overflow,0);
  assert.equal(total.pooled.report.leadLost,0);
  assert.throws(()=>evidenceSummary([...rows,...rows]));
  assert.throws(()=>evidenceSummary(empty.slice(1)));
});
