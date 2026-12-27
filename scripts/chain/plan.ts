import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import type {Metric} from '../../src/domain/contracts.ts';
import {versionOf} from '../../src/runtime/requests.ts';
import {createSnapshotReadTools} from '../../src/data/snapshot-tools.ts';
import {casesFor,type Example} from '../market/generate.ts';
import {names} from '../market/judge.ts';

export const slots=[0,32,1024] as const;
export const modes=['clean','scan','early','together','blocked','late','approval','exhausted'] as const;
export type Mode=typeof modes[number];
export type Registration={input:Example['input'];reads:string;decision:string;next?:Metric};
export type Condition={mode:Mode;focus:Metric[];paired:boolean};
export type Phase='local'|'first'|'retry';
export type Read={path:string;metric:Metric;cost:number;damaged:boolean};

export async function register():Promise<Registration[]>{
  const archive=JSON.parse(await readFile(new URL('../../eval/results/market-http.json',import.meta.url),'utf8'));
  const examples=[0,1,2].flatMap(i=>casesFor('confirmation',i));
  assert.equal(archive.rows.length,39);
  const inputs=examples.map(({input},i)=>{
    const {id,inputVersion,decision,reads}=archive.rows[i];
    assert.equal(input.diagnosisCase.caseId,id);assert.equal(versionOf(input),inputVersion);
    assert.match(reads,/^uv[osmp]*$/);
    const next:Metric|undefined=names[reads[2] as keyof typeof names];
    return {input,reads,decision,next};
  });
  assert.equal(inputs.filter(x=>x.next).length,37);
  return inputs;
}

export function plan(r:Registration):Condition[]{
  const start:Condition[]=[
    {mode:'clean',focus:[],paired:false},
    {mode:'scan',focus:[],paired:false},
    {mode:'early',focus:['units_sold'],paired:true},
    {mode:'together',focus:['units_sold','visitors'],paired:true},
    {mode:'blocked',focus:['units_sold'],paired:false},
  ];
  if(r.next)start.push(
    {mode:'late',focus:[r.next],paired:true},
    {mode:'approval',focus:[r.next],paired:false},
    {mode:'exhausted',focus:['units_sold',r.next],paired:false});
  return start;
}

// Only test servers pass these settings to the trusted local adapter.
// No scenario, expected answer or fault metadata goes into a request body.
export function provider(input:Example['input'],version:string,condition:Condition,phase:Phase){
  assert.equal(versionOf(input),version);
  const tools=createSnapshotReadTools(input,version),routing=tools.routing!;
  const {mode,focus}=condition;
  const events:Read[]=[],seen=new Set<string>();
  let forbidden=0;
  const routes=routing.routes.map(r=>{
    const index=r.kind==='index';
    const approval=(m:Metric)=>focus.includes(m)&&(mode==='approval'||(!index&&mode==='blocked'));
    const active=(m:Metric)=>!(index&&(mode==='scan'||phase==='retry'&&focus.includes(m)));
    return {...r,adapter:{...r.adapter,
      sourceActive:(m:Metric)=>active(m)&&r.adapter.sourceActive(m),
      queryPolicy:(m:Metric)=>approval(m)?{businessRisk:1,prerequisiteMet:true}:r.adapter.queryPolicy(m),
      queryMetric(m:Metric,signal?:AbortSignal){
        if(approval(m)||!active(m)){forbidden++;throw Error('Unapproved physical route')}
        const key=r.id+'-'+m;
        const damaged=phase!=='retry'&&index&&focus.includes(m)&&!seen.has(key)&&mode!=='approval';
        seen.add(key);
        const result=r.adapter.queryMetric(m,signal);
        assert.ok(Array.isArray(result)&&result.length===28);
        events.push({path:r.kind,metric:m,cost:r.cost(m),damaged});
        return damaged?result.slice(1):result;
      }}};
  });
  return {tools:{...tools,routing:{...routing,routes}},events,get forbidden(){return forbidden}};
}
