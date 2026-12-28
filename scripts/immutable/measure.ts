import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {DiagnosisReport} from '../../src/agent/diagnose.ts';
import type {Metric} from '../../src/domain/contracts.ts';
import type {BusinessDataset} from '../../src/data/json-tools.ts';
import {buildDashboard} from '../../src/server.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import {acceptBusinessInput} from '../../src/runtime/intake.ts';
import {buildSupplementPlan} from '../../src/runtime/supplements.ts';
import {publicationAudit} from '../../src/runtime/publication.ts';
import {checkSnapshotReads} from '../../src/runtime/read-integrity.ts';
import {localTokenizer} from '../../src/experiments/replay.ts';
import {fixedReview,modes,type Audit,type Mode} from './controller.ts';

const letters:Record<Metric,string>={units_sold:'u',visitors:'v',stock_on_hand:'s',paid_orders:'o',promotion_active:'m',price:'p'};
function canonical(x:unknown):unknown{
  if(!x||typeof x!=='object')return x;
  if(Array.isArray(x))return x.map(canonical);
  return Object.fromEntries(Object.entries(x).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonical(v)]));
}
const digest=(x:unknown)=>hash('sha256',JSON.stringify(canonical(x)));
const byKey=(a:string,b:string)=>a<b?-1:a>b?1:0;
export function outcome(report:DiagnosisReport){
  const board=buildDashboard(report);
  const {reason,...verdict}=report.verification;
  const {trace,queriedMetrics,observations,verification,...retained}=report;
  const rows=observations.toSorted((a,b)=>byKey(a.observationId,b.observationId));
  const selected=[...new Set(queriedMetrics)].sort();
  const {sources,series,causes,run:{figures,sensitivity,weekdays,completion,outcome}}=board;
  const key=(s:typeof sources[number])=>JSON.stringify([s.source,s.metric]);
  const plan=buildSupplementPlan(report,''); // no sample-specific filling suggestions
  const view=digest({retained,verdict,selected,rows,plan,series,causes,figures,sensitivity,weekdays,completion,
    sources:sources.toSorted((a,b)=>byKey(key(a),key(b))),outcome});
  const decision=outcome==='investigate'?report.ranking[0]!.cause:outcome;
  return {view,decision};
}
type Cell=Audit&ReturnType<typeof outcome>&{sequence:string;rows:number};
export type Pair=Record<Mode,Cell>;
export async function actualTrial(raw:BusinessDataset,mode:Mode,maxFollowUpQueries:number){
  const input=acceptBusinessInput(raw),version=versionOf(input);
  const notes:Audit[]=[];
  const setup=fixedReview(mode,item=>notes.push(item));
  const provider=setup.snapshotProvider(input,version);
  const {tools,audit}=checkSnapshotReads(input,version,provider);
  const publication=publicationAudit(await localTokenizer());
  const report=await setup.diagnose(input.diagnosisCase,tools,{maxFollowUpQueries,
    contextTokenCounter:publication.count,onTrace:publication.observe,synthetic:input.synthetic,
    provenance:input.provenance??'unverified-user-json'});
  assert.ok(publication.accepts(input,report));
  assert.equal(versionOf(input),version);
  const execute=report.trace.filter(e=>e.kind==='tool_decision'&&e.decision==='execute');
  assert.deepEqual(execute.map(e=>e.metric),report.queriedMetrics);
  assert.equal(audit.verified,execute.length);
  assert.equal(audit.rejected+audit.unresolved,0);
  assert.equal(notes.length,1);
  const entry=notes[0]!;
  const holds=report.trace.filter(e=>e.kind==='tool_decision'&&e.decision!=='execute');
  assert.equal(holds.length,entry.halted?1:0);
  if(entry.halted)assert.deepEqual([holds[0]!.metric,holds[0]!.decision],[entry.halted,'block']);
  const sequence=report.queriedMetrics.map(k=>letters[k]).join('');
  // Every accepted read is a full, checked batch of that metric, even when it occurs twice.
  const rows=report.queriedMetrics.reduce((n,m)=>n+report.observations.filter(r=>r.metric===m).length,0);
  const cell:Cell={sequence,rows,...outcome(report),...entry};
  return {report,cell};
}
export async function compare(input:BusinessDataset,limit:number):Promise<Pair>{
  const pair={} as Pair;
  for(const mode of modes){
    const {cell}=await actualTrial(input,mode,limit);
    pair[mode]=cell;
  }
  return pair;
}

const isClaim=(s:string)=>!['uncertain','incomparable','normal'].includes(s);
export function assess(a:Cell,b:Cell){
  const changed=a.decision!==b.decision;
  return {
    saved:a.sequence.length-b.sequence.length,
    removed:a.rows-b.rows,changed,
    weaker:changed&&isClaim(a.decision)&&!isClaim(b.decision),
    stronger:changed&&isClaim(b.decision)&&!isClaim(a.decision),
    different:a.view!==b.view,
    lostMetric:[...a.sequence].some(c=>!b.sequence.includes(c)),
  };
}
function checkCell(cell:Cell,mode:Mode,limit:number,base:Cell){
  const {sequence,rows,view,decision,halted,steps,saved,checks}=cell;
  assert.ok([rows,steps,saved,checks].every(v=>Number.isSafeInteger(v)&&v>=0));
  assert.match(sequence,/^uv[uvsopm]*$/);assert.ok(sequence.length<=limit+2);
  assert.ok([...sequence].every(key=>sequence.split(key).length<=3));
  assert.match(view,/^[0-9a-f]{64}$/);
  assert.ok(['joint','normal','incomparable','uncertain','traffic_decline','conversion_decline',
    'price_or_promotion_change','stockout'].includes(decision));
  assert.ok(base.sequence.startsWith(sequence)&&base.rows>=rows);
  assert.ok(steps<=checks*limit&&checks<=limit);
  if(mode==='existing')assert.deepEqual([steps,checks,halted],[0,0,null]);
  if(mode!=='project')assert.deepEqual([steps,saved],[0,0]);
  if(halted!==null){
    assert.ok(Object.hasOwn(letters,halted)&&checks>0&&sequence.includes(letters[halted]));
    assert.equal(base.sequence[sequence.length],letters[halted]);
    assert.ok(!isClaim(decision));
    if(mode==='last')assert.equal(sequence.length,limit+1);
    if(mode==='project')assert.ok(saved>=1&&steps>=saved&&saved===base.sequence.length-sequence.length);
  }else{
    assert.equal(saved,0);
    assert.deepEqual([sequence,rows,view,decision],[base.sequence,base.rows,base.view,base.decision]);
  }
}
export type Observation={group:string;pair:Pair};
export function groupResults(data:Observation[],limit:number){
  assert.ok(data.length&&Number.isSafeInteger(limit)&&limit>=0&&limit<=10);
  const methods={} as Record<Mode,{reads:number;rows:number;saved:number;removed:number;helped:number;groups:number;
    different:number;lostMetric:number;changed:number;stronger:number;weaker:number;checks:number;steps:number}>;
  for(const mode of modes){
    const groups=new Set<string>();
    const result={reads:0,rows:0,saved:0,removed:0,helped:0,groups:0,different:0,lostMetric:0,
      changed:0,stronger:0,weaker:0,checks:0,steps:0};
    for(const {pair,group} of data){
      assert.ok(group&&isDeepStrictEqual(Object.keys(pair).sort(),[...modes].sort()));
      const cell=pair[mode],base=pair.existing;
      checkCell(cell,mode,limit,base);
      const score=assess(base,cell);
      result.reads+=cell.sequence.length;result.rows+=cell.rows;
      result.checks+=cell.checks;result.steps+=cell.steps;
      result.saved+=score.saved;result.removed+=score.removed;
      if(score.saved){result.helped++;groups.add(group)}
      for(const key of ['different','lostMetric','changed','stronger','weaker'] as const)result[key]+=Number(score[key]);
    }
    result.groups=groups.size;
    methods[mode]=result;
  }
  return {inputs:data.length,products:new Set(data.map(o=>o.group)).size,methods};
}
