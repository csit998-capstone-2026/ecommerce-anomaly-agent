import type { Metric, ToolDecision } from '../domain/contracts.ts';
import type { ReadOnlyDiagnosisTools } from '../agent/diagnose.ts';
import { decideDiagnosisRead, type ReadPolicyAdapter } from './tool-gate.ts';

export interface ReadRoute {
  id: string;
  kind: 'index' | 'scan' | 'adapter';
  cost(metric: Metric): number;
  probability(metric: Metric): number;
  version(): string;
  adapter: Required<ReadPolicyAdapter> & Pick<ReadOnlyDiagnosisTools,'queryMetric'>;
}

export interface ReadRouting {
  version: string;
  routes: readonly ReadRoute[];
  budget(metric: Metric): number;
}

type Estimate = { id: string; cost: number; p: number };
type Plan = { ids: string[]; success: number; expected: number; worst: number };
type Proposal = { caseId:string; toolName:string; metric:Metric };

function checkPaths(ids:string[]) {
  if (ids.length>12 || new Set(ids).size!==ids.length ||
      ids.some(id=>typeof id!=='string'||!id.trim()||id.length>96)) throw Error('Invalid read route IDs');
}

function checkBudget(budget:number) {
  if (!Number.isSafeInteger(budget)||budget<0) throw Error('Invalid read budget');
}

function compare(a:Plan,b:Plan) {
  // Round only for comparison so 0.98 and 1 - 0.1 * 0.2 tie at the target.
  const key=(n:number)=>Math.round(n*1e9);
  return Math.min(key(b.success),980000000)-Math.min(key(a.success),980000000) ||
    key(a.expected)-key(b.expected) || key(b.success)-key(a.success) || a.worst-b.worst ||
    (a.ids[0]!==b.ids[0] ? (a.ids[0]!<b.ids[0]!?-1:1) : 0) ||
    a.ids.length-b.ids.length || (a.ids[1]===b.ids[1]?0:a.ids[1]!<b.ids[1]!?-1:1);
}

/** At most two sequential reads. Planning never executes the second read. */
export function planRead(options:readonly Estimate[],budget:number,attempts:number):Plan|undefined {
  checkBudget(budget);
  checkPaths(options.map(x=>x.id));
  if(!Number.isInteger(attempts)||attempts<0||attempts>2)throw Error('Invalid read attempt limit');
  for(const {cost,p} of options){
    if(!Number.isSafeInteger(cost)||cost<1||cost>1_000_000||!Number.isFinite(p)||p<=0||p>1)
      throw Error('Invalid route estimate');
  }
  if(!attempts)return;
  const plans:Plan[]=[];
  for(const first of options){
    if(first.cost>budget)continue;
    plans.push({ids:[first.id],success:first.p,expected:first.cost,worst:first.cost});
    if(attempts===1)continue;
    for(const next of options){
      if(next.id===first.id||first.cost+next.cost>budget)continue;
      plans.push({ids:[first.id,next.id],success:1-(1-first.p)*(1-next.p),
        expected:first.cost+(1-first.p)*next.cost,worst:first.cost+next.cost});
    }
  }
  return plans.sort(compare)[0];
}

interface Attempt { remaining: number; used: Set<string> }
interface ReadChoice {
  decision: ToolDecision;
  route?: { kind:ReadRoute['kind']; fallback:boolean; cost:number };
  adapter?: Pick<ReadOnlyDiagnosisTools,'queryMetric'>;
  validateReturn?():void;
  accept?():void;
}

function gate(proposal:Proposal,path:ReadRoute,version:string,allowed:ReadonlySet<Metric>):ToolDecision {
  const {caseId,toolName}=proposal;
  const tools=path.adapter;
  if(!tools || !['index','scan','adapter'].includes(path.kind) ||
      typeof path.version!=='function'||path.version()!==version||
      (['sourceActive','sourceSlug','sourceState','queryPolicy','toolMetrics','queryMetric'] as const)
        .some(key=>typeof tools[key]!=='function')){
    return {caseId,toolName,action:'block',reason:'读取路径未提供同一快照或授权信息不完整'};
  }
  return decideDiagnosisRead(proposal,tools,allowed);
}

/** One per diagnosis. A repair spends remaining allowance and never reuses a failed path. */
export function createReadPlanner(tools:ReadOnlyDiagnosisTools, allowed:ReadonlySet<Metric>) {
  const routing=tools.routing;
  const version=routing?.version;
  const paths=routing?.routes.map(route=>({...route}));
  if(routing!==undefined){
    if(!paths||typeof version!=='string'||!version.trim())throw Error('Missing read snapshot');
    checkPaths(paths.map(x=>x.id));
  }
  const pending=new Map<Metric,Attempt>();
  return function choose(proposal:Proposal,canRepair:boolean):ReadChoice {
    const {caseId,toolName,metric}=proposal;
    const base=decideDiagnosisRead(proposal,tools,allowed);
    if(base.action!=='execute')return {decision:base};
    if(!routing||!paths||!version)return {decision:base,adapter:tools};
    const state=pending.get(metric)??{remaining:routing.budget(metric),used:new Set<string>()};
    checkBudget(state.remaining);
    const options:Estimate[]=[];
    let approval:ToolDecision|undefined;
    for(const route of paths){
      if(state.used.has(route.id))continue;
      const check=gate(proposal,route,version,allowed);
      if(check.action==='request_approval')approval=check;
      if(check.action==='execute')options.push({id:route.id,cost:route.cost(metric),p:route.probability(metric)});
    }
    const attempts=Math.min(2-state.used.size,canRepair?2:1);
    const plan=planRead(options,state.remaining,attempts);
    if(!plan)return {decision:approval??{caseId,toolName,action:'block',
      reason:'当前快照下没有符合权限、状态和剩余成本限制的读取路径'}};
    const route=paths.find(r=>r.id===plan.ids[0])!;
    const cost=options.find(e=>e.id===route.id)!.cost;
    const second=decideDiagnosisRead(proposal,tools,allowed);
    if(second.action!=='execute')return {decision:second};
    const confirmed=gate(proposal,route,version,allowed);
    if(confirmed.action!=='execute')return {decision:confirmed};
    if(routing.version!==version||route.version()!==version||route.cost(metric)!==cost){
      return {decision:{caseId,toolName,action:'block',reason:'读取前快照或成本发生变化，已停止本次读取'}};
    }
    const fallback=state.used.size>0;
    state.used.add(route.id);
    state.remaining-=cost;
    pending.set(metric,state);
    const label={index:'索引',scan:'逐行',adapter:'适配器'}[route.kind];
    return {
      decision:{caseId,toolName,action:'execute',reason:
        (fallback?'重新核验后切换至':'核验通过，使用')+label+'读取同一快照'},
      route:{kind:route.kind,cost,fallback},adapter:route.adapter,
      validateReturn(){
        if(route.version()!==version||routing.version!==version)throw Error('读取期间数据版本发生变化');
      },
      accept(){pending.delete(metric)},
    };
  };
}
