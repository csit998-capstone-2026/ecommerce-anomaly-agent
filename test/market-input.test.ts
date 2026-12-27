import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {casesFor,config,scenarios,reference,fingerprints,type Scenario} from '../scripts/market/generate.ts';

test('R345–348: balanced distinct streams, neutral snapshots, independent outcomes and stable fingerprints',()=>{
  const source=readFileSync('scripts/market/generate.ts','utf8');
  assert.doesNotMatch(source,/src\/(?:algorithms|agent)|market\/methods|operator-corpus|confirmation\.ts/);
  assert.deepEqual(config,{development:{products:18,seed:630127},confirmation:{products:96,seed:918553}});
  assert.equal(scenarios.length,13);
  const ids=new Set(),groups=new Map<string,number>();
  for(const split of ['development','confirmation'] as const){
    const seen=new Set(),items=fingerprints(split);
    assert.deepEqual(items,fingerprints(split));
    assert.equal(items.count,config[split].products*13);
    for(let p=0;p<config[split].products;p++){
      const group=casesFor(split,p);
      assert.deepEqual(group.map(x=>x.truth.scenario),scenarios);
      const first=group[0]!;
      const {skuId}=first.input.diagnosisCase;
      assert.ok(!seen.has(skuId));
      seen.add(skuId);
      const unit=split+'/'+first.truth.tier;
      groups.set(unit,(groups.get(unit)??0)+1);
      for(const {input,truth,costs} of group){
        const {caseId}=input.diagnosisCase;
        assert.equal(skuId,input.diagnosisCase.skuId);
        assert.equal(truth.product,p);
        assert.equal(truth.tier,first.truth.tier);
        assert.match(caseId,/^s-[0-9a-f]{20}$/);
        assert.equal(input.synthetic,true);
        assert.deepEqual(Object.keys(input).sort(),['diagnosisCase','observations','provenance','synthetic']);
        assert.match(input.provenance!,/^controlled-market$/);
        assert.ok(!ids.has(caseId));ids.add(caseId);
        assert.equal(costs.visitors,1);assert.equal(costs.units_sold,1);
        assert.deepEqual(costs,first.costs);
        assert.equal(input.observations.length,28*6);
        assert.doesNotThrow(()=>acceptBusinessInput(input));
        const days=new Map<string,Record<string,number|null>>();
        for(const row of input.observations){
          assert.equal(row.caseId,caseId);
          assert.equal(row.source,'day-'+row.metric);
          assert.ok(row.observationId.startsWith(caseId+'-'));
          assert.equal(row.status,row.value===null?'missing':'ok');
          if(!days.has(row.observedDate))days.set(row.observedDate,{});
          days.get(row.observedDate)![row.metric]=row.value;
        }
        assert.equal(days.size,28);
        let before=0,after=0;
        for(const [i,r] of [...days.values()].entries()){
          if(r.visitors!==null)assert.ok(r.visitors!>=r.paid_orders!);
          assert.ok(r.units_sold!>=r.paid_orders!);
          if(!r.paid_orders)assert.equal(r.units_sold,0);
          if(r.stock_on_hand===0)assert.equal(r.units_sold,0);
          assert.equal(r.visitors===null,truth.scenario==='visitsHidden'&&i>=14+truth.onset);
          assert.equal(r.stock_on_hand===null,truth.scenario==='supplyHidden'&&i>=14+truth.onset&&i<20+truth.onset);
          if(i<14)before+=r.units_sold!;else after+=r.units_sold!;
        }
        assert.equal(before,truth.before);assert.equal(after,truth.after);
        assert.ok(truth.noPrimary>=truth.after);
        assert.equal(truth.undisturbed,first.truth.after);
        assert.equal(truth.primary,reference(truth));
        assert.equal(truth.loose,reference(truth,true));
      }
    }
    assert.throws(()=>casesFor(split,config[split].products));
    assert.throws(()=>casesFor(split,-1));
  }
  assert.equal(groups.size,6);
  for(const [key,n] of groups)assert.equal(n,key.startsWith('development')?6:32);
});

test('R346–347: hidden and fully visible variants share buyers, and later changes cannot alter earlier sales',()=>{
  const group=casesFor('development',2);
  const trace=(scenario:Scenario,metric:string)=>group.find(x=>x.truth.scenario===scenario)!.input.observations
    .filter(r=>r.metric===metric).map(r=>r.value);
  for(const [a,b] of [['visitsHidden','visits'],['supplyHidden','supply'],['latePrice','payment']] as const)
    for(const metric of ['units_sold','paid_orders'])assert.deepEqual(trace(a,metric),trace(b,metric));
  assert.deepEqual(trace('basket','paid_orders'),trace('natural','paid_orders'));
  assert.deepEqual(trace('lateSupply','units_sold').slice(0,24),trace('visits','units_sold').slice(0,24));
  assert.deepEqual(trace('lateSupply','units_sold').slice(24),[0,0,0,0]);
  assert.equal(trace('supply','stock_on_hand').filter(n=>n===0).length,6);
  assert.equal(trace('orderSpike','units_sold').filter((n,i)=>n!==trace('natural','units_sold')[i]).length,1);
});

test('R347: independent integer action threshold, half-share attribution, no dominant answer and one-unit sensitivity',()=>{
  const check=(before:number,after:number,noPrimary:number,scenario:Scenario='visits',loose=false)=>
    reference({before,after,noPrimary,scenario},loose);
  assert.equal(check(0,0,1),'defer');
  assert.equal(check(10,10,14),'normal');
  assert.equal(check(10,9,10),'traffic_decline');
  assert.equal(check(100,80,90),'traffic_decline');
  assert.equal(check(100,80,89),'defer');
  assert.equal(check(100,80,81,'visits',true),'traffic_decline');
  for(const s of ['visitsHidden','supplyHidden','basket','joint','orderSpike','natural'] as const)
    assert.equal(check(100,20,100,s),'defer');
  assert.equal(check(100,30,49,'lateSupply'),'defer');
  assert.equal(check(100,30,70,'lateSupply'),'traffic_decline');
  assert.equal(check(100,80,100,'latePrice'),'conversion_decline');
});
