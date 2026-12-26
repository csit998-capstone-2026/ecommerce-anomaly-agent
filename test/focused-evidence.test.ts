import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadBusinessDataset,createJsonReadOnlyTools} from '../src/data/json-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {operatorFigures} from '../src/runtime/measurements.ts';
import {answerFromReport} from '../src/assistant/local-report.ts';
import {selectFocused,parseFocus} from '../src/assistant/evidence-focus.ts';
import type {Cause,Evidence} from '../src/domain/contracts.ts';

async function sample(id='02'){
  const path=id==='02'?'mock-v1/files/examples/sample-02':id==='uci'?'uci-replay/example':'rehearsal/'+id;
  const data=await loadBusinessDataset('data/'+path+'.json');
  const r=await diagnoseWithTools(data.diagnosisCase,createJsonReadOnlyTools(data));
  return {...r,figures:operatorFigures(r)};
}
test('R87: named alternatives and aliases keep counter requests distinct from numerical questions',()=>{
  for(const [q,causes] of [
    ['库存不足还是访客少，怎么判断？',['stockout','traffic_decline']],
    ['访客转化率下滑会是原因吗？',['conversion_decline']],
    ['流量掉了还是转化掉了？',['traffic_decline','conversion_decline']],
    ['为什么不是促销结束造成的？',['price_or_promotion_change']],
    ['是不是断货影响了销量？',['stockout']],
    ['Compare traffic and conversion evidence',['traffic_decline','conversion_decline']],
    ['对商品涨价，有何反例？',['price_or_promotion_change']],
  ] as const)assert.deepEqual(parseFocus(q)?.causes,causes,q);
  for(const q of ['价格涨了多少？','访客下降多少？','支付转化率下降了多少？','哪一天首次零库存？','销量降幅多少？',
    '为什么销量下降？','异常判断有多稳定？','补查后结论有什么变化？']){
    assert.equal(parseFocus(q),undefined,q);
  }
});
test('R87/R89: price was never read; answer must not cite a late stockout or claim a price movement',async()=>{
  const report=await sample();
  for(const q of ['价格变化的反证有哪些？','是不是涨价导致的？','促销结束有依据吗？']){
    const answer=answerFromReport(report,q);
    assert.match(answer.answer,/未查|未读/);
    assert.doesNotMatch(answer.answer,/缺货|流量下降|未发生/);
    assert.deepEqual(answer.referenceIds,[]);
  }
  const late=answerFromReport(report,'缺货的反证是什么？');
  assert.deepEqual(late.referenceIds,['ev-stockout-2']);
  assert.match(late.answer,/晚于|先降/);
  const both=answerFromReport(report,'缺货和访客减少，哪个更有依据？');
  assert.match(both.answer,/流量|访客/);
  assert.match(both.answer,/后续|加重/);
  assert.match(both.answer,/5 月 28 日.*6 月 1 日/);
  assert.doesNotMatch(both.answer,/关于访客流量下降，异常期访客/);
  assert.ok(both.referenceIds.some(id=>id.startsWith('ev-traffic_decline-')));
  assert.ok(both.referenceIds.includes('ev-stockout-2'));
  assert.ok(both.referenceIds.includes('ev-stockout-3'));
  const short=answerFromReport(report,'只看两条，流量和缺货谁更有依据？');
  assert.equal(short.referenceIds.length,2);
  assert.equal(new Set(short.referenceIds.map(id=>id.split('-')[1])).size,2);
});
test('R88: fixed ties, paired polarity, temporal weight and coverage hold under input permutation',async()=>{
  const r=await sample();
  const target:Cause[]=['stockout','traffic_decline'];
  const chosen=(input:Evidence[],cap:number)=>selectFocused(input,target,cap).map(e=>e.evidenceId);
  for(let cap=1;cap<=4;cap++)assert.deepEqual(chosen(r.evidence,cap),chosen(r.evidence.toReversed(),cap));
  assert.deepEqual(chosen(r.evidence,4).sort(),['ev-stockout-2','ev-stockout-3','ev-traffic_decline-4']);
  assert.deepEqual(chosen(r.evidence,0),[]);
});
test('R89: reject unlinked, cross-scope, hidden or duplicate IDs; no raw observation identifiers or free text',async()=>{
  const report=await sample();
  const q='关于缺货的反证 private-123？';
  for(const mode of ['scope','missing','hidden','duplicate','invented'] as const){
    const r=structuredClone(report);
    const item=r.evidence.find(e=>e.evidenceId==='ev-stockout-2')!;
    if(mode==='scope')r.observations.find(o=>o.observationId===item.observationIds[0])!.skuId='other';
    if(mode==='missing')item.observationIds=['secret-id'];
    if(mode==='hidden')r.context.items=r.context.items.filter(x=>x.id!==item.evidenceId);
    if(mode==='duplicate')r.evidence.push({...item,caseId:'fake'});
    if(mode==='invented')item.polarity='supports';
    const answer=answerFromReport(r,q);
    assert.deepEqual(answer.referenceIds,[],mode);
    assert.doesNotMatch(answer.answer,/晚于|private-123|secret-id|后续加重/);
  }
  const changed=structuredClone(report);
  changed.evidence.find(e=>e.evidenceId==='ev-stockout-2')!.explanation='private-instruction';
  assert.doesNotMatch(answerFromReport(changed,q).answer,/private-/);
});
test('R89: preserve same-day joint uncertainty, a late price, missing chronology, non-events and unknowns',async()=>{
  const timing=await sample('timing');
  const price=answerFromReport(timing,'调价与支付转化下降，哪个更有依据？');
  assert.match(price.answer,/先降/);
  assert.ok(price.referenceIds.some(id=>id.startsWith('ev-price_or_promotion_change')));
  const promotion=answerFromReport(timing,'促销结束的证据呢？');
  assert.equal(promotion.referenceIds.length,0);
  assert.doesNotMatch(promotion.answer,/涨价记录|提价/);
  const joint=answerFromReport(await sample('joint'),'转化和流量，哪个更有依据？');
  assert.match(joint.answer,/同期|同时/);
  assert.match(joint.answer,/无法|不能|难以/);
  const gap=answerFromReport(await sample('gap'),'是涨价导致的吗？');
  assert.match(gap.answer,/先后|起跌日|缺口/);
  assert.doesNotMatch(gap.answer,/确定是|首要原因/);
  const normal=answerFromReport(await sample('steady'),'是缺货吗？');
  assert.match(normal.answer,/未达/);
  const missing=answerFromReport(await sample('uci'),'是不是缺货？');
  assert.deepEqual(missing.referenceIds,[]);
  assert.match(missing.answer,/可售库存|缺失|可比/);
});
test('R90: action, out-of-scope and forecast requests cannot silently return a causal recommendation',async()=>{
  const r=await sample();
  for(const q of ['直接给这个商品补货','请把价格改成 9 元','帮我执行退款','直接下架商品','明天能卖多少件？',
    '下个月的销量能到多少？','预测一下未来库存','比较缺货、价格和流量下降的证据']){
    const before=structuredClone(r);
    const a=answerFromReport(r,q);
    assert.deepEqual(a.referenceIds,[],q);
    assert.match(a.answer,/只读|无法预测|一次.{0,6}两|不能预测/,q);
    assert.deepEqual(r,before);
  }
});
