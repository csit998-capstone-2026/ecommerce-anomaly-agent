import assert from 'node:assert/strict';
import type {DiagnosisReport} from '../../src/agent/diagnose.ts';
import {METRIC_UNITS,type Observation,type Metric} from '../../src/domain/contracts.ts';
import {validateBusinessDataset} from '../../src/data/json-tools.ts';
import {predatesObservedDay} from '../../src/algorithms/daily-observations.ts';
import {businessOutcome} from '../../src/runtime/business-state.ts';
import {reportChunks} from '../../src/algorithms/report-budget.ts';
import {compact,packetBook} from '../context-packet.ts';
import {questions} from '../inquiry/compare.ts';

export const layouts=['runs','copies','rows'] as const;
export type Layout=typeof layouts[number];
type Quality='valid'|'undated'|'stale'|'missing'|'error';
export type Value=[number,Metric,number,string,Quality,number|null];
type Cell=number|[Quality,number|null];
type Segment=[number,Metric,number,string,Cell[]];
export function asValue(o:Observation,n:number,source:number):Value{
  const quality=o.status!=='ok'?o.status:predatesObservedDay(o)?'stale':o.sourceUpdatedAt===null?'undated':'valid';
  return [n,o.metric,source,o.observedDate,quality,o.value===0?0:o.value];
}

export function sequence(points:Value[]):Segment[]{
  const out:Segment[]=[];
  let nextDay=0;
  for(const [id,metric,src,date,state,n] of points){
    const tail=out.at(-1);
    const day=Date.parse(date);
    if(!tail||tail[0]+tail[4].length!==id||tail[1]!==metric||tail[2]!==src||day!==nextDay)
      out.push([id,metric,src,date,[]]);
    out.at(-1)![4].push(state==='valid'?n!:[state,n]);
    nextDay=day+86400000;
  }
  return out;
}

export function valueSource(r:DiagnosisReport){
  assert.ok(r.observations.length<=2048&&r.evidence.length<=32,'Input exceeds local review limits');
  const {diagnosisCase,observations,evidence,context}=r;
  validateBusinessDataset({diagnosisCase,observations});
  assert.ok(observations.every(o=>r.queriedMetrics.includes(o.metric)));
  const chunks=reportChunks(evidence);
  const visible=context.items.map(x=>x.id);
  assert.deepEqual([...visible,...context.omittedIds].sort(),chunks.map(c=>c.id).sort());
  for(const row of context.items){
    const c=chunks.find(v=>v.id===row.id)!;
    assert.ok(row.mode==='full'||row.mode==='summary');
    assert.equal(row.text,row.mode==='summary'?c.summaryText:c.fullText);
  }
  const book=packetBook(r);
  const sources=[...new Set(book.rows.map(row=>row.source))].sort();
  const ids=new Map(sources.map((s,i)=>[s,i+1]));
  const points=book.rows.map((r,i)=>asValue(r,i+1,ids.get(r.source)!));
  const screened=!!r.verification.screening;
  const allowed=book.facts.filter(f=>!screened&&visible.includes(f.item.evidenceId));
  const {baselineWindow:b,anomalyWindow:a}=diagnosisCase;
  const header={baseline:[b.start,b.end],observed:[a.start,a.end],decision:businessOutcome(r),synthetic:r.synthetic};
  function question(index:number){
    assert.ok(Number.isSafeInteger(index)&&index>=0&&index<questions.length);
    const {topics,text}=questions[index]!;
    const facts=allowed.filter(x=>topics.includes(x.item.cause)).map(f=>({...f,
      slot:2*topics.indexOf(f.item.cause)+Number(f.item.polarity==='contradicts')}));
    const available=topics.map((topic,i)=>[topic,facts.filter(f=>f.slot===i*2).length,facts.filter(f=>f.slot===i*2+1).length]);
    return {index,screened,points,facts,info:{question:text,...header,available}};
  }
  return question;
}
export const tape=(r:DiagnosisReport,index:number)=>valueSource(r)(index);
export type Tape=ReturnType<typeof tape>;
export type Unit=Tape['facts'][number];

const task='复核单品销量变化，逐项引用事实编号。候选不等于因果。按available的支持、反对数量说明缺口，勿补写未列证据。缺报、过期或错误值不能当成有效值。';
const labels='行号区间含两端，来源为本报告内序号。';
const hints={
  rows:'每行依次为行号、指标、来源、日期、状态、值。',
  runs:'每段按起始行号、指标、来源、首日、连续日值排列。逐日行号加一。数字为有效值，其他为[状态,值]。',
  copies:'每条事实分别附段表。每段按起始行号、指标、来源、首日、连续日值排列。逐日行号加一。数字为有效值，其他为[状态,值]。'
};
function fact({item:e,numbers}:Unit){
  return {id:e.evidenceId,topic:e.cause,side:e.polarity,text:e.explanation,
    event:e.eventDay,drop:e.salesDropDay,role:e.temporalRole,rows:compact(numbers)};
}
export function render(q:Tape,picked:Unit[],layout:Layout){
  assert.ok(layouts.includes(layout));
  const slots=new Set<number>(),used=new Set<number>();
  let position=-1;
  for(const f of picked){
    const next=q.facts.indexOf(f);
    assert.ok(next>position&&!slots.has(f.slot));
    position=next;slots.add(f.slot);
    for(const n of f.numbers)used.add(n);
  }
  const points=[...used].sort((a,b)=>a-b).map(n=>q.points[n-1]!);
  const values=layout==='rows'?points:layout==='runs'?sequence(points):
    picked.map(f=>sequence(f.numbers.map(n=>q.points[n-1]!)));
  return JSON.stringify({task,...q.info,layout,format:labels+hints[layout],units:METRIC_UNITS,
    facts:picked.map(fact),values});
}
