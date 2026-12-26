import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { createJsonReadOnlyTools, type BusinessDataset } from '../src/data/json-tools.ts';
import { buildDashboard } from '../src/server.ts';
import { answerFromReport } from '../src/assistant/local-report.ts';

async function sample(id:string): Promise<BusinessDataset> {
  return JSON.parse(await readFile(new URL('../data/mock-v1/files/examples/sample-'+id+'.json',import.meta.url),'utf8'));
}
function run(data:BusinessDataset) {
  return diagnoseWithTools(data.diagnosisCase,createJsonReadOnlyTools(data));
}
for (const offset of [0,1]) {
  test('all views agree on a daily source offset of '+offset+' visitor',async()=>{
    const data=await sample('01');
    const visitors=data.observations.filter(o=>o.metric==='visitors' && o.status==='ok');
    data.observations.push(...visitors.map(o=>({...o,observationId:'copy-'+o.observationId,source:'copy',value:o.value!+offset})));
    const report=await run(data);
    const dashboard=buildDashboard(report);
    const gaps=dashboard.series.filter(row=>row.visitors===null).length;
    assert.equal(gaps,offset ? visitors.length : 0);
    if (offset) {
      assert.notEqual(report.verification.status,'supported');
      assert.match(report.verification.reason,/冲突/);
      assert.equal(report.queriedMetrics.filter(m=>m==='visitors').length,2);
      assert.ok(report.ranking.find(c=>c.cause==='traffic_decline')!.score<0.55);
    } else {
      assert.equal(report.verification.status,'supported');
      assert.equal(report.queriedMetrics.filter(m=>m==='visitors').length,1);
    }
  });
}
test('error is visible separately from missing for both disrupted feeds and follow-up advice', async()=>{
  const report=await run(await sample('04'));
  for (const metric of ['visitors','stock_on_hand']) {
    const sources=buildDashboard(report).sources.filter(r=>r.metric===metric);
    assert.equal(sources.reduce((a,v)=>a+v.error,0),14);
    assert.equal(sources.reduce((a,v)=>a+v.missing,0),0);
  }
  const reply=answerFromReport(report,'还需要补查哪些数据？');
  assert.match(reply.answer,/访客/);
  assert.match(reply.answer,/库存/);
});
test('an unqueried order feed does not turn an observed traffic series into a data gap',async()=>{
  const report=await run(await sample('02'));
  const conversion=buildDashboard(report).causes.find(row=>row.cause==='conversion_decline')!;
  assert.match(conversion.explanation,/未查询.*支付订单/);
  assert.doesNotMatch(conversion.explanation,/访客|visitors/);
});
test('negative evidence stays attached to the right hypothesis and inside the evidence budget',async()=>{
  const report=await run(await sample('02'));
  const item=report.evidence.find(e=>e.cause==='stockout' && e.polarity==='contradicts')!;
  assert.ok(item);
  const answer=answerFromReport(report,'有没有反对证据？');
  assert.match(answer.answer,/缺货.*晚于/);
  assert.match(answer.answer,/流量下降.*没有|流量下降.*未找到/);
  assert.ok(answer.referenceIds.includes(item.evidenceId));
  assert.ok(answer.referenceIds.every(id=>report.evidence.some(e=>e.evidenceId===id && e.polarity==='contradicts')));
  const off=answerFromReport({...report,context:{...report.context,items:[]}},'反证呢');
  assert.deepEqual(off.referenceIds,[]);
  assert.match(off.answer,/预算/);
  const wrong=answerFromReport({...report,evidence:report.evidence.map(e=>e===item?{...e,caseId:'wrong'}:e)},'反对证据');
  assert.ok(!wrong.referenceIds.includes(item.evidenceId));
});
