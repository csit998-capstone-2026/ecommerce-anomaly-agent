import {submissionKey} from '../../src/runtime/requests.ts';
import type {createRunStore} from '../../src/runtime/run-store.ts';
import type {DateWindow,Cause} from '../../src/domain/contracts.ts';
import type {BusinessOutcome} from '../../src/runtime/business-state.ts';

export class Problem extends Error{
  status:number;
  code:string;
  itemId?:string;
  constructor(status:number,code:string,itemId?:string){
    super(code);this.status=status;this.code=code;this.itemId=itemId;
  }
}
export type Status='pending'|'working'|'closed';
type Action='create'|'note'|'start'|'finish'|'reopen'|'attach';
type Live=ReturnType<ReturnType<typeof createRunStore>['get']>;
export interface Ref{runId:string;inputVersion:string}
export interface Source extends Ref{
  storeId:string;skuId:string;baselineWindow:DateWindow;anomalyWindow:DateWindow;
  priorVersions?:string[];
  synthetic:boolean|null;outcome:BusinessOutcome;cause:Cause|null;changeRatio:number|null;parentVersion:string|null;
}
interface Form{owner:string;note:string;due:string|null}
export interface Command extends Form{
  key:string;expected:number;id:string|null;action:Action;ref:Ref|null;via?:Ref[];
}
export interface Entry extends Form{
  id:string;revision:number;status:Status;action:Action;at:string;source:Source;
}
export const itemId=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
export const runId=(v:unknown):v is string=>typeof v==='string'&&v.startsWith('run-')&&itemId(v.slice(4));
export const version=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function day(v:unknown):v is string{
  if(typeof v!=='string'||!/^\d{4}-\d\d-\d\d$/.test(v)||v.startsWith('0000'))return false;
  const instant=Date.parse(v+'T00:00:00Z');
  return Number.isFinite(instant)&&new Date(instant).toISOString().slice(0,10)===v;
}
export function keyDigest(key?:string|string[]){
  if(key===undefined)throw new Problem(428,'KEY_REQUIRED');
  if(!itemId(key))throw new Problem(400,'INVALID_KEY');
  return submissionKey(key)!;
}
function invalid():never{throw new Problem(400,'INVALID_FORM')}
function field(v:unknown,max:number){
  if(typeof v!=='string')invalid();
  const s=v.replace(/\r\n/g,'\n').trim();
  if(!s||Array.from(s).length>max||/[\p{Cs}\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(s)||
    (max===32&&s.includes('\n'))||!s.replace(/[\p{Cf}\s]/gu,''))invalid();
  return s;
}
export function exact(v:unknown,allowed:string[]):v is Record<string,unknown>{
  return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===allowed.length&&allowed.every(k=>Object.hasOwn(v,k));
}
export function command(input:unknown,rawKey:string|string[]|undefined,id:string|null,match?:string|string[]):Command{
  const key=keyDigest(rawKey);
  if(id!==null&&match===undefined)throw new Problem(428,'VERSION_REQUIRED');
  if(id===null?match!==undefined:typeof match!=='string'||!/^"[1-9]\d{0,2}"$/.test(match))throw new Problem(400,'INVALID_VERSION');
  if(!input||typeof input!=='object'||(id!==null&&!itemId(id)))invalid();
  const expected=typeof match==='string'?Number(match.slice(1,-1)):0;
  const action=id===null?'create':(input as {action?:unknown}).action;
  if(id!==null&&!['note','start','finish','reopen','attach'].includes(action as string))invalid();
  const needsRef=action==='attach'||action==='create';
  const fields=['owner','note','due',...(id?['action']:[]),...(needsRef?['runId','inputVersion']:[])];
  const withPath=action==='attach'&&Object.hasOwn(input,'via');
  if(withPath)fields.push('via');
  if(!exact(input,fields))invalid();
  const {due}=input;
  if(due!==null&&(action==='finish'||!day(due)))invalid();
  const ref=needsRef&&runId(input.runId)&&version(input.inputVersion)?{runId:input.runId,inputVersion:input.inputVersion}:null;
  if(needsRef&&!ref)invalid();
  let via:Ref[]|undefined;
  if(withPath){
    if(!ref||!Array.isArray(input.via)||input.via.length<1||input.via.length>19)invalid();
    const runs=new Set([ref.runId]),versions=new Set([ref.inputVersion]);
    via=input.via.map(x=>{
      if(!exact(x,['runId','inputVersion'])||!runId(x.runId)||!version(x.inputVersion)||
        runs.has(x.runId)||versions.has(x.inputVersion))invalid();
      runs.add(x.runId);versions.add(x.inputVersion);
      return {runId:x.runId,inputVersion:x.inputVersion};
    });
  }
  return {key,id,expected,action:action as Action,ref,...via&&{via},owner:field(input.owner,32),note:field(input.note,500),due};
}

export function nextStatus(status:Status,action:Exclude<Action,'create'>):Status{
  if(status!=='closed'&&(action==='note'||action==='attach'))return status;
  if(status==='pending'&&action==='start'||status==='closed'&&action==='reopen')return 'working';
  if(status==='working'&&action==='finish')return 'closed';
  throw new Problem(409,'INVALID_TRANSITION');
}

export function sourceOf(run:Live,ref:Ref,followedBy?:string):Source{
  if(!run)throw new Problem(404,'RUN_GONE');
  if(run.status!=='completed'||!run.report)throw new Problem(409,'RUN_PENDING');
  if(followedBy&&run.successorRunId!==followedBy)throw new Problem(409,'MISSING_LINK');
  if(!followedBy&&run.successorRunId)throw new Problem(409,'SUPERSEDED');
  const r=run.report;
  const {storeId,skuId,caseId,baselineWindow,anomalyWindow}=r.diagnosisCase;
  if(run.runId!==ref.runId||r.runId!==ref.runId||r.inputVersion!==ref.inputVersion||
    run.inputVersion!==ref.inputVersion||run.storeId!==storeId||run.skuId!==skuId||run.caseId!==caseId)
    throw new Problem(409,'SOURCE_MISMATCH');
  const {outcome}=r;
  const dates=({start,end}:DateWindow)=>({start,end});
  return {runId:ref.runId,inputVersion:ref.inputVersion,storeId,skuId,
    baselineWindow:dates(baselineWindow),anomalyWindow:dates(anomalyWindow),synthetic:r.synthetic??null,outcome,
    cause:outcome==='investigate'?r.ranking[0]!.cause:null,
    changeRatio:outcome==='incomparable'?null:r.salesSummary.changeRatio,parentVersion:r.revision?.parentVersion??null};
}
