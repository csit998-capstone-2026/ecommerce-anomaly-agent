import assert from 'node:assert/strict';
import type {Cause,Evidence} from '../src/domain/contracts.ts';
import type {DiagnosisReport} from '../src/agent/diagnose.ts';
import {selectReportContext} from '../src/algorithms/report-budget.ts';
import {answerFromReport,answerGeneralReport} from '../src/assistant/local-report.ts';

// This annotated question bank never imports or interrogates the proposed parser.
const names:Record<Cause,string>={stockout:'缺货',traffic_decline:'访客流量下降',
  conversion_decline:'支付转化下降',price_or_promotion_change:'价格或促销变化'};
const keys=Object.keys(names) as Cause[];
type Question={prompt:string;causes:Cause[];against:boolean};
export const questionBank:Question[]=[
  ...keys.map(a=>({prompt:'关于'+names[a]+'，有哪些证据？',causes:[a],against:false})),
  ...keys.map(a=>({prompt:'针对'+names[a]+'，有哪些反证？',causes:[a],against:true})),
  ...keys.flatMap((a,i)=>keys.slice(i+1).map(b=>({
    prompt:'比较'+names[a]+'和'+names[b]+'的证据，哪个更能解释销量初跌？',causes:[a,b],against:false,
  }))),
];
const budgets=[16,32,64,128,512],caps=[2,4];
type Visible=Pick<Evidence,'evidenceId'|'cause'|'polarity'>;

export function strengthBaseline(visible:readonly Evidence[],q:Question,cap:number){
  const value=(e:Evidence)=>e.quality*e.strength*e.temporalMatch;
  return visible.filter(e=>q.causes.includes(e.cause)&&(!q.against||e.polarity==='contradicts'))
    .sort((a,b)=>value(b)-value(a)||(a.evidenceId<b.evidenceId?-1:a.evidenceId>b.evidenceId?1:0))
    .slice(0,cap).map(e=>e.evidenceId);
}

export function scoreReferences(visible:readonly Visible[],q:Question,cap:number,ids:readonly string[]){
  const byId=new Map(visible.map(e=>[e.evidenceId,e]));
  assert.equal(byId.size,visible.length);
  const targets=new Map<string,Visible>();
  for(const row of visible){
    if(q.causes.indexOf(row.cause)<0||q.against&&row.polarity!=='contradicts')continue;
    targets.set(row.evidenceId,row);
  }
  const available=[...targets.values()],subjects=new Set(available.map(e=>e.cause));
  const eligible=subjects.size>0, allRequestedAvailable=subjects.size===q.causes.length;
  const chosen=available.filter(row=>ids.includes(row.evidenceId));
  const covered=new Set(chosen.map(e=>e.cause));
  const dual=(facts:Visible[])=>q.causes.some(c=>new Set(facts.filter(e=>e.cause===c).map(e=>e.polarity)).size===2);
  const outsideBudget=ids.some(id=>!byId.has(id));
  const unrelated=ids.some(id=>byId.has(id)&&!targets.has(id));
  const noEvidenceCitation=!eligible&&ids.length>0;
  const duplicate=ids.length!==new Set(ids).size,overCap=ids.length>cap;
  const valid=!outsideBudget&&!unrelated&&!duplicate&&!overCap;
  return {eligible,allRequestedAvailable,pairsAvailable:dual(available),allCovered:valid&&eligible&&subjects.size===covered.size,
    paired:valid&&dual(chosen),unrelated,noEvidenceCitation,outsideBudget,duplicate,overCap};
}

const methods=['general','strength','focused'] as const;
type Method=typeof methods[number];
type Probe={id:string;budget:number;cap:number;index:number;visible:Visible[];tokens:number;references:Record<Method,string[]>};
export function compareQuestions(report:DiagnosisReport,count:(s:string)=>number):Probe[]{
  const id=report.diagnosisCase.caseId;
  const focus={lead:report.ranking[0]?.cause,later:report.verification.laterCause};
  const probes:Probe[]=[];
  for(const budget of budgets){
    const context=selectReportContext(report.evidence,focus,budget,count);
    const visibleIds=new Set(context.items.map(text=>text.id));
    const tokens=context.items.reduce((sum,text)=>sum+count(text.text),0);
    assert.equal(tokens,context.estimatedTokens);
    assert.ok(tokens<=budget&&context.items.length===visibleIds.size);
    const filtered=report.evidence.filter(e=>visibleIds.has(e.evidenceId));
    assert.equal(filtered.length,visibleIds.size);
    const visible=filtered.map(({evidenceId,cause,polarity})=>({evidenceId,cause,polarity}));
    const r:DiagnosisReport={...report,context,contextBudgetTokens:budget,tokenAccounting:'provided-counter'};
    for(const cap of caps)for(const [index,q] of questionBank.entries()){
      const prompt=(cap===2?'只看两条，':'')+q.prompt;
      const general=answerGeneralReport(r,prompt).referenceIds.slice(0,cap);
      const strength=strengthBaseline(filtered,q,cap);
      const focused=answerFromReport(r,prompt).referenceIds;
      probes.push({id,budget,cap,index,visible,tokens,references:{general,strength,focused}});
    }
  }
  return probes;
}

export function summarizeQuestions(rows:Probe[]){
  const cases=new Set(rows.map(r=>r.id)).size;
  assert.ok(cases>0);
  assert.equal(rows.length,cases*budgets.length*caps.length*questionBank.length);
  assert.equal(new Set(rows.map(r=>JSON.stringify([r.id,r.budget,r.cap,r.index]))).size,rows.length);
  const conditions=budgets.flatMap(budget=>caps.map(cap=>{
    const group=rows.filter(row=>row.budget===budget&&row.cap===cap);
    assert.equal(group.length,cases*questionBank.length);
    const scores=group.map(r=>{
      const q=questionBank[r.index];
      assert.ok(q&&Number.isSafeInteger(r.index)&&Number.isSafeInteger(r.tokens)&&r.tokens>=0&&r.tokens<=budget);
      const result=(m:Method)=>scoreReferences(r.visible,q,cap,r.references[m]);
      return {general:result('general'),strength:result('strength'),focused:result('focused'),compare:q.causes.length===2};
    });
    const n=scores.length;
    const eligible=scores.filter(s=>s.focused.eligible).length;
    const pairsAvailable=scores.filter(s=>s.focused.pairsAvailable).length;
    const compareBoth=scores.filter(s=>s.compare&&s.focused.allRequestedAvailable).length;
    const measure=(m:Method)=>{
      const total=(key:keyof ReturnType<typeof scoreReferences>)=>scores.filter(s=>s[m][key]).length;
      return {allCovered:total('allCovered'),paired:total('paired'),
        bothCovered:scores.filter(s=>s.compare&&s[m].allRequestedAvailable&&s[m].allCovered).length,
        unrelated:total('unrelated'),outsideBudget:total('outsideBudget'),noEvidenceCitation:total('noEvidenceCitation'),
        duplicate:total('duplicate'),overCap:total('overCap')};
    };
    const paired=(k:'allCovered'|'paired')=>({
      wins:scores.filter(s=>s.focused[k]&&!s.strength[k]).length,
      losses:scores.filter(s=>!s.focused[k]&&s.strength[k]).length,
    });
    return {budget,cap,n,eligible,unanswerable:n-eligible,pairsAvailable,compareBoth,
      general:measure('general'),strength:measure('strength'),focused:measure('focused'),
      pairedDelta:{allCovered:paired('allCovered'),paired:paired('paired')}};
  }));
  const promote=conditions.every(({focused:f,strength:s})=>!f.unrelated&&!f.outsideBudget&&!f.noEvidenceCitation&&
    !f.duplicate&&!f.overCap&&f.allCovered>=s.allCovered);
  return {cases,questions:questionBank.length,conditions,promote};
}
