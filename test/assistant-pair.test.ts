import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildDashboard} from '../src/server.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {createJsonReadOnlyTools,loadBusinessDataset} from '../src/data/json-tools.ts';
import {answerFromReport} from '../src/assistant/local-report.ts';
import {pairTopics,comparisonMessage,alignedPair} from '../web/runtime-ui.js';

async function prepare(n='02',budget=1024){
  const data=await loadBusinessDataset('data/mock-v1/files/examples/sample-'+n+'.json');
  const report=await diagnoseWithTools(data.diagnosisCase,createJsonReadOnlyTools(data),{
    contextWindowTokens:15360+budget,
  });
  return {report,board:buildDashboard(report)};
}
test('R440: preview reflects a visible support and objection, an unqueried metric, absent data, and omitted context',async()=>{
  const normal=await prepare();
  const list=pairTopics(normal.board);
  assert.equal(list.length,4);
  const stock=list.find((x:any)=>x.cause==='stockout');
  assert.match(stock.hint,/支持.*反证/);assert.ok(stock.yes.length&&stock.no.length);
  assert.match(list.find((x:any)=>x.cause==='conversion_decline').hint,/未查询.*支付订单/);
  assert.match(pairTopics((await prepare('02',0)).board).find((x:any)=>x.cause==='stockout').hint,/未纳入问答/);
  assert.match(pairTopics((await prepare('04')).board).find((x:any)=>x.cause==='stockout').hint,/不足|未查询/);
  assert.deepEqual(pairTopics({...normal.board,run:{...normal.board.run,verification:{screening:{outcome:'normal'}}}}),[]);
  assert.deepEqual(pairTopics({...normal.board,context:null}),[]);
});
test('R441: actual replies must match every selected topic and polarity, including when the evidence budget is empty',async()=>{
  for(const [n,limit] of [['02',1024],['02',0],['04',1024]] as const){
    const {report,board}=await prepare(n,limit);
    const list=pairTopics(board);assert.equal(list.length,4);
    for(let a=0;a<3;a++)for(let b=a+1;b<4;b++){
      const picked=[list[a],list[b]];
      const req=comparisonMessage(picked),reply=answerFromReport(report,req);
      const visible=picked.filter(x=>x.yes.length||x.no.length).length;
      assert.equal(req.includes('正反证据'),visible>0,req);
      assert.equal(req.includes('缺口'),visible<2,req);
      assert.ok(alignedPair(picked,reply),req);
      assert.ok(!alignedPair(picked,{...reply,topic:{}}));
      if(reply.referenceIds.length){
        assert.ok(!alignedPair(picked,{...reply,referenceIds:reply.referenceIds.slice(1)}));
        assert.ok(!alignedPair(picked,{...reply,referenceIds:[...reply.referenceIds,reply.referenceIds[0]]}));
      }
      assert.ok(!alignedPair(picked,{...reply,referenceIds:[...reply.referenceIds,'foreign']}));
    }
    assert.throws(()=>comparisonMessage([list[0]]));
    assert.throws(()=>comparisonMessage([list[1],list[1]]));
  }
});
