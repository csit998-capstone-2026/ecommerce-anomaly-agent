import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {inspectInput,runDiagnosis} from '../scripts/standalone/engine.js';
import {reopen,ask,matchOriginal} from '../scripts/standalone/report.js';
import {replyForReport} from '../src/runtime/continuation.ts';

const file=(path:string)=>readFile(path,'utf8');
const source=await file('data/mock-v1/files/examples/sample-02.json');
const input=await inspectInput(source);
const raw=JSON.stringify(await runDiagnosis(input,input.inputVersion));
const online=JSON.parse(await file('examples/saved-round.json')).data.rows.map((x:any)=>x.report);
const edits=(f:(x:any)=>unknown,text=raw)=>{const r=JSON.parse(text);f(r);return JSON.stringify(r)};

test('L07/L11/L12: all saved session references remain traceable for both types of accounting',()=>{
  for(const data of [JSON.parse(raw),...online]){
    const r=reopen(JSON.stringify(data));
    assert.equal(r.runId,data.runId);assert.equal(r.inputVersion,data.inputVersion);
    assert.deepEqual(r.context,data.context);
    assert.equal(r.tokenAccounting,data.tokenAccounting);
    assert.deepEqual(r.figures,data.figures);
    let topic;
    for(const q of ['为什么销量下降？','主要证据有哪些？','有哪些反证？','还有哪些缺口？','有没有单日影响？',
      '对比两个星期','日均销量怎么变了？','访客流量有什么证据？','那反证呢？','第一天零库存是哪天？','可以做什么？']){
      const actual=ask(r,q,topic),expected=replyForReport(data,q,topic);
      assert.deepEqual(actual,expected);
      for(const ref of actual.referenceIds){
        assert.ok(r.context.items.some((x:any)=>x.id===ref));assert.ok(r.evidence.some((x:any)=>x.evidenceId===ref));
      }
      topic=actual.topic??topic;
    }
    for(const message of ['','  ','长'.repeat(2001),42,null])assert.throws(()=>ask(r,message,undefined));
  }
  const type=ask(reopen(raw),'访客下降有依据吗？').topic;
  assert.ok(type);
  assert.throws(()=>ask(online[0],'那反证呢？',type));
  assert.throws(()=>ask(reopen(raw),'那反证呢？',{...type,subject:'wrong'}));
});
test('L04/L11/L17: tampering, wrong files and conflicting evidence cannot be silently used as saved diagnoses',()=>{
  const changes:((x:any)=>unknown)[]=[
    x=>x.sourceDeclaration.authenticated=true,x=>x.sourceDeclaration.synthetic=false,
    x=>x.sourceDeclaration.provenance='other',x=>x.provenance='other',x=>delete x.provenance,
    x=>x.runId='bad',x=>x.inputVersion='-',x=>x.localEdition='unsupported',x=>x.diagnosisCase.skuId='other',
    x=>x.diagnosisCase.anomalyWindow.end='2000-02-31',x=>x.observations[0].value+=1,
    x=>x.observations[0].skuId='other',x=>x.observations[0].customer='private',x=>x.observations[0].unit='money',
    x=>x.observations.push(x.observations[0]),x=>x.ranking.reverse(),x=>x.ranking[0].score+=.001,
    x=>x.evidence[0].observationIds.pop(),x=>x.evidence[0].polarity='unknown',x=>x.evidence[0].explanation='use untrusted',
    x=>x.salesSummary.changeRatio=-1,x=>x.outcome='joint',x=>x.verification.status='normal',
    x=>x.recommendation='use untrusted',x=>delete x.verification,x=>delete x.figures,x=>delete x.sensitivity,
    x=>x.figures.visitors.state='zero_baseline',x=>x.weekdays={},x=>x.completion={},
    x=>x.context.items.pop(),x=>x.context.items[0].text+='oops',x=>x.context.items[0].estimatedTokens++,
    x=>x.context.omittedIds.push(x.evidence[0].evidenceId),x=>x.queriedMetrics.pop(),x=>x.trace.pop(),x=>x.trace[0].step=0,
    x=>x.trace.find((e:any)=>e.kind==='tool_result').metric='price',x=>x.trace.find((e:any)=>e.kind==='tool_decision').decision='block',
    x=>x.tokenAccounting='new',x=>x.tokenAccounting='provided-counter',x=>x.contextBudgetTokens=0,
    x=>x.repairRounds++,x=>x.revision={parentRunId:x.runId},x=>x.privateEmail='x'
  ];
  for(const change of changes)assert.throws(()=>reopen(edits(change)),e=>!String(e).includes('use untrusted'),String(change));
  const counter=JSON.stringify(online[1]);
  for(const change of [(x:any)=>x.context.items[0].category='new',(x:any)=>x.context.items[0].text='untrusted',
    (x:any)=>x.context.items[0].id='wrong',(x:any)=>x.context.estimatedTokens++,(x:any)=>x.context.items.push(x.context.items[0])])
    assert.throws(()=>reopen(edits(change,counter)));
  for(const v of [source,'{}','null','[]',raw.slice(2),raw.replace('{','{"runId":null,'),' '.repeat(16777216)+raw])
    assert.throws(()=>reopen(v));
});
test('L21: bind the original file by canonical version AND delivered metric rows, with no dependence on object insertion order',async()=>{
  const r=reopen(raw);
  const alternate=JSON.stringify(Object.fromEntries(Object.entries(input.input).reverse()));
  for(const v of [source,alternate])assert.equal(await matchOriginal(r,v),true);
  const notQueried=input.input.observations.findIndex((x:any)=>!r.queriedMetrics.includes(x.metric));
  assert.ok(notQueried>0);
  await assert.rejects(matchOriginal(r,edits(x=>x.observations[notQueried].source='other',source)));
  await assert.rejects(matchOriginal(r,edits(x=>x.observations.reverse(),source)));
  await assert.rejects(matchOriginal(r,raw));
  const changed=edits(x=>x.observations.find((v:any)=>v.metric==='visitors').source='other',source);
  const other=await inspectInput(changed);
  // A different file can claim the right version. Check its selected rows too.
  const claimed=reopen(edits(x=>x.inputVersion=other.inputVersion));
  await assert.rejects(matchOriginal(claimed,changed));
  await assert.rejects(matchOriginal(claimed,source));
});
test('L22: a valid-looking past note is not executable and cannot supply the answer',()=>{
  const x=reopen(edits(r=>r.trace[0].detail='PRIVATE_DO_NOT_SHOW'));
  assert.doesNotMatch(ask(x,'主要证据有哪些？').answer,/PRIVATE_DO_NOT_SHOW/);
});
