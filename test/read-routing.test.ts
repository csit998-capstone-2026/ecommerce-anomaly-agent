import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeFixture,queryFixtureMetric } from '../src/data/fixtures.ts';
import { planRead, type ReadRoute } from '../src/algorithms/read-routing.ts';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { createSnapshotReadTools } from '../src/data/snapshot-tools.ts';
import { METRIC_UNITS, type Metric } from '../src/domain/contracts.ts';

const fixture=makeFixture('stockout',0);
const run=(paths:ReadRoute[],opts={},extra={},budget=10)=>diagnoseWithTools(fixture.diagnosisCase,{
  routing:{version:'one',budget:()=>budget,routes:paths},
  queryMetric(){throw Error('Unrouted reads are forbidden')},...extra
},opts);
function route(id:string,cost:number,p:number,log:string[],override={}):ReadRoute{
  return {id,kind:'adapter',cost:()=>cost,probability:()=>p,version:()=>'one',
    adapter:{sourceActive:()=>true,sourceState:()=>'healthy',sourceSlug:()=>id,
      queryPolicy:()=>({businessRisk:.05,prerequisiteMet:true}),
      toolMetrics:()=>Object.keys(METRIC_UNITS) as Metric[],
      queryMetric(metric){log.push(id+'/'+metric);return queryFixtureMetric(fixture,metric)},...override}};
}
test('Read routing: plans a reliable pair when affordable and one reliable path with no repair budget',()=>{
  const candidates=[{id:'cheap',cost:2,p:.8},{id:'fair',cost:4,p:.92},{id:'best',cost:9,p:.995}];
  assert.deepEqual(planRead(candidates,10,2)?.ids,['cheap','fair']);
  assert.deepEqual(planRead(candidates,10,1)?.ids,['best']);
  assert.equal(planRead(candidates,1,2),undefined);
  assert.equal(planRead([],20,2),undefined);
  assert.equal(planRead(candidates,20,0),undefined);
  assert.throws(()=>planRead([candidates[0],candidates[0]],4,2));
  for (const patch of [{id:''},{p:0},{p:-.1},{p:1.5},{p:NaN},{cost:0},{cost:Infinity},{cost:-3}]){
    assert.throws(()=>planRead([{...candidates[0],...patch}],8,2));
  }
  assert.throws(()=>planRead(candidates,-1,1));
  assert.throws(()=>planRead(candidates,2,3));
});

test('Read routing: all small pair orders agree with exhaustive constrained choice and ignore array order',()=>{
  let examined=0;
  for(const a of [1,3,5])for(const b of [2,3,4])for(const p of [.4,.75,.9,.98,1])for(const q of [.45,.8,.95,1]){
    const candidates=[{id:'a',cost:a,p},{id:'b',cost:b,p:q},{id:'c',cost:5,p:.93}];
    for(let budget=1;budget<=10;budget++){
      const plans=candidates.flatMap(x=>[[x],...candidates.filter(y=>y!==x).map(y=>[x,y])])
        .filter(xs=>xs.reduce((n,t)=>n+t.cost,0)<=budget);
      const score=(xs:typeof candidates)=>{
        const [x,y]=xs;
        const probability=x.p+(1-x.p)*(y?.p??0);
        const expected=x.cost+(1-x.p)*(y?.cost??0);
        return [-Math.round(Math.min(.98,probability)*1e9),Math.round(expected*1e9),
          -Math.round(probability*1e9),x.cost+(y?.cost??0)];
      };
      plans.sort((xs,ys)=>{
        const sa=score(xs),sb=score(ys);
        for(let i=0;i<sa.length;i++)if(sa[i]!==sb[i])return sa[i]-sb[i];
        return xs.map(t=>t.id).join().localeCompare(ys.map(t=>t.id).join());
      });
      const ids=plans[0]?.map(t=>t.id);
      assert.deepEqual(planRead(candidates,budget,2)?.ids,ids);
      assert.deepEqual(planRead(candidates.toReversed(),budget,2)?.ids,ids);
      examined++;
    }
  }
  assert.equal(examined,1800);
});

test('Read routing: local repair switches only the failing metric, never repeats a successful read or logs backend names',async()=>{
  const log:string[]=[];
  const a=route('confidential',2,.85,log,{queryMetric(m:Metric){
    log.push('first/'+m);if(m==='units_sold')throw Error('offline');
    return queryFixtureMetric(fixture,m);
  }});
  const report=await run([a,route('reserve',5,.95,log)]);
  assert.equal(report.verification.status,'supported');
  assert.deepEqual(log.filter(x=>x.endsWith('/units_sold')),['first/units_sold','reserve/units_sold']);
  assert.equal(log.filter(x=>x.endsWith('/visitors')).length,1);
  assert.equal(report.trace.filter(e=>e.route?.fallback).length,1);
  assert.doesNotMatch(JSON.stringify(report.trace),/confidential/);
});
test('Read routing: scope, approval, stale, invalid capability, snapshot mismatch, missing metadata and insufficient budget fail closed',async()=>{
  for(const condition of ['denied','approval','stale','scope','capability','version','metadata','cost','global']){
    const log:string[]=[];
    const a=route('a',4,1,log);
    if(condition==='denied')a.adapter.sourceActive=()=>false;
    if(condition==='approval')a.adapter.queryPolicy=()=>({businessRisk:.95,prerequisiteMet:true});
    if(condition==='stale')a.adapter.sourceState=()=>'stale';
    if(condition==='capability')a.adapter.toolMetrics=()=>[];
    if(condition==='version')a.version=()=>'two';
    if(condition==='metadata')delete (a.adapter as any).queryPolicy;
    const out=await run([a],condition==='scope'?{blockedMetrics:Object.keys(METRIC_UNITS)}:{},
      condition==='global'?{queryPolicy:()=>({businessRisk:.9,prerequisiteMet:true})}:{},condition==='cost'?2:10);
    assert.equal(log.length,0,condition);
    assert.equal(out.verification.status,'insufficient',condition);
    const action=(condition==='approval'||condition==='global')?'request_approval':'block';
    assert.ok(out.trace.some(e=>e.decision===action),condition);
  }
});
test('Read routing: never accepts an in-flight version change or a returned foreign record, and rechecks authorization on repair',async()=>{
  for(const cause of ['drift','wrong','stale-after-plan','blocked-on-retry','insufficient-budget']){
    const log:string[]=[];
    let version='one',calls=0,unavailable=false;
    const a=route('a',2,.86,log,{
      sourceState:(m:Metric)=>m==='units_sold'&&cause==='stale-after-plan'&&++calls>=2?'stale':'healthy',
      async queryMetric(m:Metric){
        log.push('a/'+m);
        const rows=queryFixtureMetric(fixture,m);
        if(m==='units_sold'){
          await Promise.resolve();
          if(cause==='wrong')rows[0]={...rows[0]!,caseId:'different'};
          else if(cause==='drift')version='two';
          else {unavailable=true;throw Error('outage')}
        }
        return rows;
      }});
    a.version=()=>version;
    const b=route('b',4,cause==='insufficient-budget'?.76:.95,log,{
      sourceActive:()=>!(cause==='blocked-on-retry'&&unavailable)});
    const report=await run([a,b],{},{},cause==='insufficient-budget'?5:10);
    assert.ok(report.observations.every(x=>x.caseId===fixture.diagnosisCase.caseId));
    if(cause==='stale-after-plan'){
      assert.ok(!log.includes('a/units_sold'));
    }else if(cause==='insufficient-budget'||cause==='blocked-on-retry'){
      assert.ok(!log.includes('b/units_sold'),cause);
      assert.equal(report.verification.status,'insufficient',cause);
    }else{
      assert.equal(log.filter(x=>x==='b/units_sold').length,1,cause);
    }
  }
});
test('Read routing: a routing timeout never triggers a spare attempt',async()=>{
  const log:string[]=[];
  const slow=route('slow',1,1,log,{queryMetric(m:Metric,signal:AbortSignal){
    log.push('slow/'+m);
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted'))));
  }});
  await assert.rejects(run([slow,route('other',3,1,log)],{toolTimeoutMs:15}),/timed out/);
  assert.equal(log.filter(x=>x.startsWith('other/')).length,0);
});
test('Read routing: snapshot paths are equivalent, capture input once and ignore user supplied routes',async()=>{
  const data={...structuredClone(fixture),routing:{budget:()=>0}};
  const tools=createSnapshotReadTools(data,'v1');
  data.observations.length=0;
  const out=await diagnoseWithTools(fixture.diagnosisCase,tools);
  assert.ok(out.trace.some(e=>e.route?.kind==='index'));
  assert.equal(out.verification.status,'supported');
  for(const m of Object.keys(METRIC_UNITS) as Metric[]){
    const paths=await Promise.all(tools.routing!.routes.map(p=>p.adapter.queryMetric(m)));
    assert.deepEqual(paths[0],paths[1]);
    assert.deepEqual(paths[0],queryFixtureMetric(fixture,m));
  }
});
