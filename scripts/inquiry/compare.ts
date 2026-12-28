import assert from 'node:assert/strict';
import type {DiagnosisReport} from '../../src/agent/diagnose.ts';
import type {Cause,Evidence} from '../../src/domain/contracts.ts';
import {reportChunks,selectReportContext} from '../../src/algorithms/report-budget.ts';
import {answerFromReport} from '../../src/assistant/local-report.ts';
import {selectNote,shortNote,type Fact} from './choose.ts';

export const label:Record<Cause,string>={traffic_decline:'访客下降',conversion_decline:'支付转化下降',
  stockout:'缺货',price_or_promotion_change:'价格或促销变化'};
const pairs:readonly [Cause,Cause][]=[
  ['traffic_decline','conversion_decline'],['traffic_decline','stockout'],
  ['conversion_decline','stockout'],['traffic_decline','price_or_promotion_change'],
  ['conversion_decline','price_or_promotion_change'],['stockout','price_or_promotion_change'],
];
export const questions=pairs.map(topics=>({topics,text:'比较'+topics.map(c=>label[c]).join('和')+'，请一并列出正反证据。'}));
export const budgets=[0,16,32,48,64,128] as const;
export const methods=['general','filtered','cheap','free','kept'] as const;
export type Method=typeof methods[number];
type Counter=(text:string)=>number;

function checkSource(report:DiagnosisReport){
  const {diagnosisCase:c,evidence,observations,ranking,context}=report;
  const ids=new Set(evidence.map(e=>e.evidenceId));
  assert.equal(ids.size,evidence.length);assert.ok(ids.size<=32);
  const visible=context.items.map(item=>item.id);
  assert.deepEqual([...visible,...context.omittedIds].sort(),[...ids].sort());
  const chunks=new Map(reportChunks(evidence).map(x=>[x.id,x]));
  for(const item of context.items){
    const chunk=chunks.get(item.id)!;
    assert.ok(item.mode==='full'||item.mode==='summary');
    assert.equal(item.text,item.mode==='full'?chunk.fullText:chunk.summaryText);
  }
  const rows=new Set<string>();
  for(const row of observations){
    assert.ok(!rows.has(row.observationId)&&row.caseId===c.caseId&&
      row.skuId===c.skuId&&row.storeId===c.storeId&&report.queriedMetrics.includes(row.metric)&&
      [c.baselineWindow,c.anomalyWindow].some(w=>w.start<=row.observedDate&&row.observedDate<=w.end));
    rows.add(row.observationId);
  }
  for(const item of evidence){
    const h=ranking.find(row=>row.cause===item.cause&&row.caseId===c.caseId);
    assert.ok(h&&c.caseId===item.caseId&&item.evidenceId.startsWith('ev-'+item.cause+'-'));
    assert.ok(item.observationIds.length&&item.observationIds.every(id=>rows.has(id)));
    assert.ok(item.polarity==='supports'||item.polarity==='contradicts');
    assert.ok((item.polarity==='supports'?h.supportEvidenceIds:h.contradictionEvidenceIds).includes(item.evidenceId));
  }
  return {chunks,visible:new Set(visible)};
}

export function prepareNote(report:DiagnosisReport,counter:Counter){
  const source=checkSource(report);
  // This cache belongs to exactly one report, never to a store, a user or the server.
  const cost=new Map<string,number>();
  function count(text:string){
    if(!cost.has(text)){
      const n=counter(text);
      assert.ok(Number.isSafeInteger(n)&&n>0);
      cost.set(text,n);
    }
    return cost.get(text)!;
  }
  const screened=!!report.verification.screening;
  const candidates=screened?[]:report.evidence.filter(e=>source.visible.has(e.evidenceId));
  const focus={lead:report.ranking[0]?.cause,later:report.verification.laterCause};
  const select=(rows:Evidence[],limit:number)=>selectReportContext(rows,focus,limit,count).items.map(x=>x.id);
  const generic=new Map<number,string[]>();
  function question(index:number,limit:number){
    assert.ok(Number.isSafeInteger(limit)&&limit>=0&&limit<=1024&&Number.isSafeInteger(index)&&questions[index]);
    const {topics,text}=questions[index]!;
    const related=candidates.filter(e=>topics.includes(e.cause));
    const visible=related.map(e=>e.evidenceId);
    const facts:Fact[]=related.map(e=>({id:e.evidenceId,
      slot:2*topics.indexOf(e.cause)+Number(e.polarity==='contradicts'),cost:count(e.explanation),
      utility:Math.round(10000*e.quality*e.strength*e.temporalMatch)}));
    function reply(ids:string[]){
      const items=ids.map(id=>{
        assert.ok(source.visible.has(id));
        const {category,summaryText}=source.chunks.get(id)!;
        return {id,category,text:summaryText,estimatedTokens:count(summaryText),mode:'summary' as const};
      });
      const tokens=items.reduce((sum,e)=>sum+e.estimatedTokens,0);
      assert.ok(tokens<=limit&&new Set(ids).size===ids.length);
      const omittedIds=report.evidence.map(e=>e.evidenceId).filter(id=>!ids.includes(id));
      const context={items,omittedIds,estimatedTokens:tokens};
      const {answer,referenceIds:refs}=screened?{answer:'销量筛查未进入原因对照，请查阅原报告。',referenceIds:[] as string[]}:
        answerFromReport({...report,context,contextBudgetTokens:limit,tokenAccounting:'provided-counter'},text);
      assert.ok(refs.every(id=>ids.includes(id)&&visible.includes(id)));
      const missingOpposition=topics.filter(cause=>related.some(e=>e.cause===cause&&e.polarity==='contradicts')&&
        !related.some(e=>e.cause===cause&&e.polarity==='contradicts'&&refs.includes(e.evidenceId)));
      return {ids:[...ids],tokens,refs,answer,missingOpposition};
    }
    if(!generic.has(limit))generic.set(limit,select(candidates,limit));
    const general=reply(generic.get(limit)!);
    const preserved=selectNote(facts,limit,general.refs);
    const unpinned=selectNote(facts,limit,[]);
    const cells={
      general,filtered:reply(select(related,limit)),cheap:reply(shortNote(facts,limit)),
      free:reply(unpinned.ids),kept:reply(preserved.ids),
    };
    assert.deepEqual(cells.kept.refs.toSorted(),preserved.ids);
    assert.equal(cells.kept.tokens,preserved.tokens);
    assert.ok(general.refs.every(id=>cells.kept.refs.includes(id)));
    return {index,limit,screened,visible,cells,extra:preserved.extra,minimum:unpinned.extra};
  }
  return question;
}
export type Review=ReturnType<ReturnType<typeof prepareNote>>;
