import {hash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {predatesObservedDay} from '../../src/algorithms/daily-observations.ts';
import {acceptBusinessInput} from '../../src/runtime/intake.ts';
import {fileIssue} from '../../src/runtime/input-format.ts';
import type {BusinessDataset} from '../../src/data/json-tools.ts';
import type {Cause,Metric} from '../../src/domain/contracts.ts';
import {validateSheet} from './schema.js';

export const freeze=(value:unknown)=>hash('sha256',JSON.stringify(value,(_,v)=>{
  if(!v||typeof v!=='object'||Array.isArray(v))return v;
  return Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]]));
}));
const id=(prefix:string,n:number)=>prefix+String(n).padStart(3,'0');
const digest=/^[a-f0-9]{64}$/;
function mapToAlias(table:Map<string,string>,key:string,prefix:string){
  if(!table.has(key))table.set(key,id(prefix,table.size+1));
  return table.get(key)!;
}
type Use='practice'|'local';
export interface Study{schema:1;methods:string;use:Use;nonce:string;batch:string;cases:BusinessDataset[]}
export type Label={id:string;choice:'single'|'joint'|'normal'|'uncertain'|'incomparable';causes:Cause[]};
export type Row=Label&{keys:string[];next:Metric[]};

export function makeStudy(raw:unknown,methods:string,use:Use,nonce:string=randomUUID()):Study{
  if(!Array.isArray(raw)||!raw.length||raw.length>100||!digest.test(methods)||
    !['practice','local'].includes(use)||!/^[\da-f-]{36}$/.test(nonce))throw Error('请提供 1 至 100 份数据和有效批次信息。');
  const groups=new Map<string,string>(),seen=new Set<string>(),cases:BusinessDataset[]=[],identity=new Set<string>();
  for(const [i,entry] of raw.entries()){
    if(fileIssue(entry)||Buffer.byteLength(JSON.stringify(entry))>1048576)throw Error('请删除多余字段并核对单例大小。');
    let d:BusinessDataset;
    try{d=acceptBusinessInput(entry)}catch{throw Error('第 '+(i+1)+' 份数据不符合单商品输入契约。')}
    if(use==='practice'&&d.synthetic!==true)throw Error('练习只允许合成数据。');
    const {baselineWindow,anomalyWindow,storeId,skuId,caseId}=d.diagnosisCase;
    if(identity.has(caseId))throw Error('案例编号重复。');
    identity.add(caseId);
    for(const w of [baselineWindow,anomalyWindow]){
      if(Date.parse(w.end)-Date.parse(w.start)>365*86400000)throw Error('每段日期最多 366 天。');
    }
    // Prevent trivially renamed copies from inflating n. Source timestamps matter only to staleness here.
    const observations=d.observations.map(o=>JSON.stringify([o.observedDate,o.metric,o.value,o.status,predatesObservedDay(o)])).sort();
    const key=freeze([baselineWindow,anomalyWindow,observations]);
    if(seen.has(key))throw Error('存在重复的经营快照。');
    seen.add(key);
    const scope={caseId:id('c',i+1),storeId:'store',skuId:mapToAlias(groups,JSON.stringify([storeId,skuId]),'p')};
    const sources=new Map<string,string>();
    const clean={
      diagnosisCase:{...scope,schemaVersion:1,baselineWindow,anomalyWindow},
      observations:d.observations.map((o,j)=>({
        ...scope,schemaVersion:1,observationId:id('r',j+1),observedDate:o.observedDate,metric:o.metric,value:o.value,
        status:o.status,unit:o.unit,source:mapToAlias(sources,o.source,'s'),sourceUpdatedAt:o.sourceUpdatedAt,
        fetchedAt:o.fetchedAt,...o.status==='error'?{error:'unavailable'}:{},
      })),
      ...d.synthetic===undefined?{}:{synthetic:d.synthetic},
    };
    cases.push(acceptBusinessInput(clean));
  }
  const fields={schema:1 as const,use,nonce,methods,cases};
  return {...fields,batch:freeze(fields)};
}
export function validateStudy(study:Study,methods:string){
  if(!study||study.methods!==methods||!isDeepStrictEqual(study,makeStudy(study.cases,methods,study.use,study.nonce)))
    throw Error('数据、程序或批次已变化。请使用原批次与原代码。');
  return study;
}
type Form=ReturnType<typeof prepareForm>;
export function prepareForm(s:Study,role:'A'|'B'|'C',pair?:Comparison){
  const items=s.cases.map(({diagnosisCase:d,observations:obs})=>({
    id:d.caseId,baseline:d.baselineWindow,period:d.anomalyWindow,
    rows:obs.map(r=>({id:r.observationId,date:r.observedDate,metric:r.metric,value:r.value,source:r.source,
      state:predatesObservedDay(r)?'stale':r.status,updated:r.sourceUpdatedAt,fetched:r.fetchedAt})),
  }));
  const order=(k:string)=>items.map(c=>({...c,sort:freeze([s.nonce,k,c.id])}))
    .sort((a,b)=>a.sort<b.sort?-1:1).map(({sort,...item})=>item);
  const cases=order(role);
  if(role==='B'&&cases.length>1){
    const other=order('A');
    if(cases.every((v,i)=>v.id===other[i]!.id))cases.push(cases.shift()!);
  }
  if(role==='C'&&(!pair||pair.batch!==s.batch||!pair.disputes.length))throw Error('没有待裁决的题目。');
  const selected=role==='C'?cases.filter(c=>pair!.disputes.includes(c.id)):cases;
  const packet=freeze([s.batch,role,selected.map(c=>c.id),role==='C'?pair!.signature:null]);
  return {role,packet,batch:s.batch,use:s.use,cases:selected};
}
export function checkSheet(form:Form,value:unknown):Row[]{return validateSheet(form,value)}
function category(r:Row){return [r.choice,...r.causes.toSorted()].join('/')}
function overlap(a:Row[],b:Row[],field:'keys'|'next'){
  let empty=0,total=0;
  for(const [i,item] of a.entries()){
    const left:string[]=item[field],right:string[]=b[i]![field];
    const both=new Set([...left,...right]).size;
    if(!both)empty++;
    else total+=left.filter(k=>right.includes(k)).length/both;
  }
  return {empty,mean:empty===a.length?null:total/(a.length-empty)};
}
function agreement(a:Row[],b:Row[]){
  const disputes:string[]=[],matrix:Record<string,Record<string,number>>={};
  const n=a.length,left=a.map(category),right=b.map(category);
  for(let i=0;i<n;i++){
    const x=left[i]!,y=right[i]!;
    if(x!==y)disputes.push(a[i]!.id);
    const row=matrix[x]??={};
    row[y]=(row[y]??0)+1;
  }
  const expected=left.reduce((s,x)=>s+right.filter(y=>y===x).length,0);
  const agree=n-disputes.length;
  const kappa=expected===n*n?null:(agree*n-expected)/(n*n-expected);
  const stats={n,agree,kappa,matrix,keys:overlap(a,b,'keys'),next:overlap(a,b,'next')};
  return {stats,disputes};
}
export type Comparison={batch:string;first:unknown;second:unknown;signature:string}&ReturnType<typeof agreement>;
export function pairAnswers(s:Study,first:unknown,second:unknown):Comparison{
  const a=checkSheet(prepareForm(s,'A'),first),b=checkSheet(prepareForm(s,'B'),second);
  const data={batch:s.batch,first,second,...agreement(a,b)};
  return {...data,signature:freeze(data)};
}
export function resolveLabels(s:Study,p:Comparison,third?:unknown):Label[]{
  const actual=pairAnswers(s,p.first,p.second);
  if(!isDeepStrictEqual(p,actual))throw Error('原始标注或分歧已变化。');
  const a=checkSheet(prepareForm(s,'A'),p.first);
  if(!p.disputes.length&&third!==undefined)throw Error('本批没有分歧，不接受额外裁决。');
  const decisions=p.disputes.length?checkSheet(prepareForm(s,'C',p),third):[];
  return a.map(item=>{
    const {id,choice,causes}=decisions.find(r=>r.id===item.id)??item;
    return {id,choice,causes:causes.toSorted()};
  });
}
