import test from 'node:test';
import assert from 'node:assert/strict';
import {makeFixture} from '../src/data/fixtures.ts';
import {diagnoseFixture} from '../src/agent/diagnose.ts';
import {answerFromReport} from '../src/assistant/local-report.ts';
import {readTopic,replyForReport} from '../src/runtime/continuation.ts';

const subjects={stockout:'缺货',traffic_decline:'访客流量',conversion_decline:'支付转化',price:'价格',promotion_active:'促销'};
const runId='run-d7594549-81ea-4c76-a17d-3564cf81e90b',inputVersion='af'.repeat(32);
const report=async()=>({...await diagnoseFixture(makeFixture('stockout',1)),runId,inputVersion});

test('R153/154: named and anaphoric questions produce identical evidence scope under five subjects',async()=>{
  const data=await report();
  for(const [subject,label] of Object.entries(subjects)){
    const start=replyForReport(data,label+'能解释销量下降吗？');
    assert.deepEqual(start.topic,{subject,runId,inputVersion});
    for(const [implicit,explicit] of [
      ['那它有什么反证？','有什么反证？'],['该原因的依据是什么？','的依据是什么？'],
      ['那它是主因吗？','是主因吗？'],['这个因素有哪些反对证据？只看两条。','有哪些反证？只看两条。'],
      ['那反证呢？','的反证有哪些？'],['支持它的证据有哪些？','的证据有哪些？'],
      ['这一点能解释下降吗？','能解释销量下降吗？'],
    ]){
      const abbreviated=replyForReport(data,implicit,start.topic);
      const named=answerFromReport(data,label+explicit);
      assert.equal(abbreviated.continued,true,implicit);
      assert.deepEqual(abbreviated.topic,start.topic);
      assert.equal(abbreviated.answer,named.answer);
      assert.deepEqual(abbreviated.referenceIds,named.referenceIds);
      if(implicit.includes('两条'))assert.ok(abbreviated.referenceIds.length<=2);
    }
  }
});
test('R153: two causes, an unrelated query and safety or report boundaries cannot silently continue a prior hypothesis',async()=>{
  const data=await report();
  const {topic}=replyForReport(data,'是不是缺货？');
  assert.equal(topic?.subject,'stockout');
  for(const q of ['价格和促销变化有关系吗？','缺货和流量哪个能解释初跌？','直接帮我补货','预测明天的销量',
    '这次销量下降了多少？','主要证据有哪些？','库存有几天为零？','复核后有什么变化？','这个原因对未来的销量有什么影响？']){
    const reply=replyForReport(data,q,topic);
    assert.ok(!reply.topic&&!reply.continued,q);
    assert.deepEqual(reply.referenceIds,answerFromReport(data,q).referenceIds,q);
  }
  assert.equal(replyForReport(data,'流量的反证呢？',topic).topic?.subject,'traffic_decline');
  const unknown=replyForReport(data,'它有什么反证？');
  assert.deepEqual(unknown.referenceIds,[]);
  assert.match(unknown.answer,/请.*原因/);
  const screening={...data,verification:{...data.verification,screening:{threshold:.1,outcome:'normal' as const}}};
  assert.equal(replyForReport(screening,'缺货会导致销量下降吗？').topic,undefined);
});
test('R155: validate topic shape before binding, no arbitrary prior message or run accepted',()=>{
  const topic={runId,inputVersion,subject:'stockout'};
  assert.equal(readTopic(runId,undefined),undefined);
  assert.deepEqual(readTopic(runId,topic),topic);
  for(const value of [null,{},[],'stockout',{...topic,extra:'message'},{...topic,subject:'constructor'},
    {...topic,subject:'unknown'},{...topic,inputVersion:'xx'},{...topic,runId:null}]){
    assert.throws(()=>readTopic(runId,value),{status:400,code:'BAD_TOPIC'});
  }
  assert.throws(()=>readTopic(undefined,topic),{status:400});
  assert.throws(()=>readTopic('run-4b60d32b-c9eb-4549-aa80-a4ebc2446659',topic),{status:409,code:'TOPIC_MISMATCH'});
});
