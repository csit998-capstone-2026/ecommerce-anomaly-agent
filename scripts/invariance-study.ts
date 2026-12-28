import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import type {BusinessDataset} from '../src/data/json-tools.ts';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {createRunStore} from '../src/runtime/run-store.ts';
import {buildDashboard} from '../src/server.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {confirmationData} from './confirmation.ts';
import {loadAggregates,dataset} from '../eval/uci-replay.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';

const root=new URL('../',import.meta.url);
const output=new URL('eval/results/invariance-study.json',root);
export const equivalents=['reverse','rename','fortnight','combined'] as const;
const axes=['M1','M2','M3','M4','M5','business'] as const;
const digest=(o:unknown)=>hash('sha256',JSON.stringify(o));
const move=(s:string,d:number)=>s.replace(/\d{4}-\d\d-\d\d/g,iso=>
  new Date(Date.parse(iso)+d*86400000).toISOString().slice(0,10));
type Relation=typeof equivalents[number];
type Alternative=Relation|'mask';
type Report=Awaited<ReturnType<ReturnType<typeof createRunStore>['diagnoseNow']>>['report'];

export function alterInput(original:BusinessDataset,key:Alternative){
  const data=structuredClone(original);
  const scope=data.diagnosisCase;
  const undo=new Map<string,string>();
  const shift=key==='fortnight'||key==='combined'?14:0;
  const names=key==='rename'||key==='combined';
  const rename=(k:string,old:string)=>{undo.set(k,old);return k};
  if(names){
    for(const field of ['caseId','storeId','skuId'] as const)scope[field]=rename('variant-'+field,scope[field]);
  }
  if(shift)for(const w of [scope.baselineWindow,scope.anomalyWindow]){
    w.start=move(w.start,shift);w.end=move(w.end,shift);
  }
  if(names||shift||key==='mask'){
    data.synthetic=true;
    data.provenance='Derived relation test / '+key;
  }
  for(const [i,r] of data.observations.entries()){
    if(names){
      r.caseId=scope.caseId;r.storeId=scope.storeId;r.skuId=scope.skuId;
      r.observationId=rename('variant-row-'+(data.observations.length-i),r.observationId);
    }
    if(shift){
      r.observedDate=move(r.observedDate,shift);
      if(r.sourceUpdatedAt)r.sourceUpdatedAt=move(r.sourceUpdatedAt,shift);
      r.fetchedAt=move(r.fetchedAt,shift);
    }
    if(key==='mask'&&r.metric==='units_sold'&&r.observedDate>=scope.anomalyWindow.start&&r.observedDate<=scope.anomalyWindow.end){
      r.status='missing';r.value=null;r.sourceUpdatedAt=null;delete r.error;
    }
  }
  if(key==='reverse'||key==='combined')data.observations.reverse();
  return {data:acceptBusinessInput(data),shift,undo};
}

type Change=ReturnType<typeof alterInput>;
function signatures(r:Report,change?:Change){
  const backwards=(k:string,v:unknown)=>{
    if(typeof v==='string'){
      if(change?.undo.has(v))return change.undo.get(v);
      if(change?.shift&&k!=='observationIds')return move(v,-change.shift);
    }
    return v;
  };
  // Identifiers often contain ISO-looking substrings. Resolve them as opaque
  // keys before normalizing actual date fields or date mentions in text.
  const evidence=r.evidence.map(({observationIds,...item})=>({...item,
    origin:observationIds.map(id=>Buffer.from(change?.undo.get(id)??id).toString('hex')).sort()}));
  const presentations=r.context.items.map(item=>{
    const e=r.evidence.find(e=>e.evidenceId===item.id);
    const expected=e?.explanation+(e&&item.mode==='full'?' Evidence IDs: '+e.observationIds.join(', '):'');
    const correct=!!e&&item.text===expected;
    const text=correct?e.explanation:item.text;
    const origin=correct&&item.mode==='full'?e.observationIds.map(id=>Buffer.from(change?.undo.get(id)??id).toString('hex')).sort():[];
    return {id:item.id,category:item.category,text,mode:item.mode,origin,correct};
  });
  const parts={
    M1:[r.trace.filter(e=>e.kind==='schedule'||e.kind==='repair'),r.repairRounds],
    M2:[presentations,r.contextBudgetTokens,r.tokenAccounting],
    M3:r.trace.filter(e=>e.kind==='tool_decision'||e.kind==='tool_result'),
    M4:[r.ranking,evidence],
    M5:[r.verification,r.queriedMetrics,r.trace.filter(e=>e.kind==='verify'||e.kind==='stop')],
    business:[r.salesSummary,r.outcome,r.recommendation,r.figures,r.sensitivity,r.weekdays,r.completion],
  };
  return {full:Object.fromEntries(axes.map(axis=>[axis,hash('sha256',JSON.stringify(parts[axis],backwards))])),
    selection:hash('sha256',JSON.stringify(presentations.map(({id,category,text})=>({id,category,text})),backwards)),
    presentation:digest(presentations.map(({id,mode})=>[id,mode])),bad:presentations.some(p=>!p.correct),
    length:r.context.estimatedTokens};
}
function difference(original:ReturnType<typeof signatures>,next:ReturnType<typeof signatures>){
  return {changed:axes.filter(axis=>original.full[axis]!==next.full[axis]),
    lengthChanged:original.length!==next.length,
    selectionChanged:original.selection!==next.selection,presentationChanged:original.presentation!==next.presentation,
    badCitations:original.bad||next.bad};
}
export function compareToOriginal(original:Report,next:Report,change:Change){
  const first=signatures(original),second=signatures(next,change);
  return difference(first,second);
}
export function controlFlags(r:Report){
  const flags:string[]=[];
  if(r.outcome!=='incomparable')flags.push('outcome');
  if(r.salesSummary.changeRatio!==null||!r.salesSummary.gap)flags.push('quantity');
  if(r.verification.status==='supported'||r.verification.initialCause)flags.push('assertion');
  return flags;
}

type Population='known'|'public';
type Pair=ReturnType<typeof compareToOriginal>&{relation:Relation;digest:string};
type Row={source:Population;index:number;original:string;scope:string;pairs:Pair[];control:string[];previouslySupported:boolean};

export function aggregate(rows:Row[]){
  assert.ok(rows.length);
  const populations=[...new Set(rows.map(r=>r.source))];
  return Object.fromEntries(populations.map(source=>{
    const group=rows.filter(r=>r.source===source);
    for(const [index,row] of group.entries()){
      assert.equal(row.index,index);assert.deepEqual(row.pairs.map(p=>p.relation),equivalents);
      for(const p of row.pairs){
        assert.ok(p.changed.every(m=>axes.includes(m)));
        assert.equal(new Set(p.changed).size,p.changed.length);
        assert.match(p.digest,/^[a-f0-9]{64}$/);
      }
    }
    const comparisons=group.flatMap(r=>r.pairs);
    const byRelation=equivalents.map(relation=>{
      const pairs=comparisons.filter(p=>p.relation===relation);
      return {relation,pairs:pairs.length,changed:pairs.filter(p=>p.changed.length).length,
        lengthChanged:pairs.filter(p=>p.lengthChanged).length,
        selectionChanged:pairs.filter(p=>p.selectionChanged).length,presentationChanged:pairs.filter(p=>p.presentationChanged).length,
        badCitations:pairs.filter(p=>p.badCitations).length,
        ...Object.fromEntries(axes.map(k=>[k,pairs.filter(p=>p.changed.includes(k)).length]))};
    });
    return [source,{inputs:group.length,comparisons:comparisons.length,byRelation,
      controlFailures:group.filter(r=>r.control.length).length,previouslySupported:group.filter(r=>r.previouslySupported).length}];
  }));
}

async function stamp(){
  const extra=['scripts/invariance-study.ts','scripts/confirmation.ts','specs/002-operator-reliability/invariance.md',
    'data/uci-replay/manifest.json','data/uci-replay/daily.csv','package-lock.json'];
  const files=await Promise.all(extra.map(async path=>[path,hash('sha256',await readFile(new URL(path,root)))]));
  return {source:(await sourceSnapshot()).sourceSha256,files:Object.fromEntries(files)};
}
async function run(){
  const sourceVersion=await stamp();
  const {daily,manifest}=await loadAggregates();
  const groups={known:confirmationData().inputs,public:[...daily].map(([sku,values])=>dataset(sku,values,manifest))};
  assert.equal(groups.known.length,288);assert.equal(groups.public.length,60);
  const store=createRunStore(buildDashboard,{contextTokenCounter:await localTokenizer()});
  async function analyze(data:BusinessDataset){
    const input=acceptBusinessInput(data),version=versionOf(input);
    const {report}=await store.diagnoseNow(input,version);
    assert.equal(report.inputVersion,version);
    assert.deepEqual(report.diagnosisCase,input.diagnosisCase);
    assert.equal(report.tokenAccounting,'provided-counter');
    assert.ok(report.context.estimatedTokens<=report.contextBudgetTokens&&report.contextBudgetTokens<=1024);
    return report;
  }
  const rows:Row[]=[];
  try{
    for(const source of ['known','public'] as const){
      for(const [index,input] of groups[source].entries()){
        const first=await analyze(input),base=signatures(first);
        const active=new Set([first.inputVersion]);
        const pairs:Pair[]=[];
        for(const relation of equivalents){
          const change=alterInput(input,relation);
          const other=await analyze(change.data),after=signatures(other,change);
          active.add(other.inputVersion);
          pairs.push({relation,...difference(base,after),digest:digest(after)});
        }
        assert.equal(active.size,5);
        const control=controlFlags(await analyze(alterInput(input,'mask').data));
        rows.push({source,index,original:digest(base),scope:first.inputVersion,pairs,control,
          previouslySupported:first.verification.status==='supported'});
        if((index+1)%48===0)console.log(source,index+1);
      }
    }
    const summary=aggregate(rows);
    const stats=store.operations();
    assert.equal(stats.direct.completed,rows.length*6);
    assert.equal(stats.direct.failed+stats.direct.active+stats.adapters.active,0);
    assert.deepEqual(sourceVersion,await stamp());
    return {format:'operator-invariance-1',sourceVersion,inputDigest:digest(groups),executions:stats.direct.completed,
      summary,rowsDigest:digest(rows),rows};
  }finally{store.stop()}
}
if(import.meta.main){
  const arg=process.argv[2];
  assert.ok(arg==='--record'||arg==='--check'||arg==='--preview');
  const record=await run();
  if(arg==='--record')await writeFile(output,JSON.stringify(record,null,2)+'\n',{flag:'wx'});
  if(arg==='--check')assert.deepEqual(JSON.parse(await readFile(output,'utf8')),record);
  console.log(arg,record.executions,record.rowsDigest);
  for(const [key,group] of Object.entries(record.summary)){
    console.log(key,group.controlFailures,'control failures',group.previouslySupported,'original supported');
    console.table(group.byRelation);
  }
}
