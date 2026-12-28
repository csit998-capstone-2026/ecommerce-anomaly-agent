import {test} from 'node:test';
import assert from 'node:assert/strict';
import {paired,analyze,scoreRow,aggregate,gate} from '../scripts/stock-order/summary.ts';

const table='ABABABAB'.repeat(8);
const row=(index:number,truth:number,arm='block',stable=false)=>({
  arm,index,fault:'missing',tier:index%3,status:'ok',before:'uncertain',trial:{truth,order:[0,1,2,3,4,5],
    gap:[0,2,1,4,3,5],labels:['uncertain','read:price','stockout'],codes:stable?'A'.repeat(64):table,
    after:!stable&&truth%2?'stockout':'uncertain',resolved:stable?'A'.repeat(64):table.replaceAll('B','C')}} as any);

test('I09–10,14 distinguish stopping before a new indicator from a completed action',()=>{
  const rows=[row(0,1),row(1,2),row(2,1,'paid',true)];
  const results=rows.map(r=>scoreRow(r)!);
  assert.equal(results[0].need,'price');
  assert.equal(results[1].need,null);
  assert.equal(results[2].variable,false);
  assert.deepEqual(results[0].policy.adaptive,{path:'0',sum:64,worst:1});
  assert.equal(results[2].policy.adaptive.sum,0);
  const stats=aggregate(results);
  assert.deepEqual([stats.n,stats.changed,stats.newMetric,stats.variable,stats.combinations,stats.openWorlds],[3,1,1,2,192,64]);
  const m=stats.methods.adaptive;
  assert.deepEqual([m.days,m.reached1,m.reached3,m.worst,m.allSum],[2,3,3,1,128]);
  assert.deepEqual([stats.methods.fixed.wins,stats.methods.fixed.ties,stats.methods.fixed.losses],[0,3,0]);
});
test('I14 pair resampling retains product grouping, variable cluster sizes and reselects the best competitor',()=>{
  const grouped=[{index:0,effects:[1,-1]},{index:0,effects:[-1,1]},{index:1,effects:[0,0]}];
  const p=paired(grouped,2,200,11);
  assert.deepEqual(p,{days:0,n:3,products:2,valid:200,interval:[0,0]});
  const cross=paired([{index:0,effects:[2,-1]},{index:1,effects:[-1,2]}],2,800,12);
  assert.deepEqual(cross.interval,[-1,.5]);
  assert.equal(cross.days,.5);
  assert.deepEqual(paired([],2,500,55),null);
  assert.deepEqual(paired([{index:1,effects:[.25]}],2,100,11)?.interval,[.25,.25]);
});
test('I10 gates refuse missing rows, strong ties and a regression in one arm',()=>{
  const good={n:21,days:.12,interval:[.01,.20]};
  const group={overall:good,block:good,intermittent:good,paid:good};
  assert.equal(gate(group).recommend,true);
  for(const variant of [{overall:null},{paid:null},{block:{...good,n:19}},
      {intermittent:{...good,days:-.06}},{overall:{...good,interval:[0,.3]}},{overall:{...good,days:.09}}])
    assert.equal(gate({...group,...variant}).recommend,false);
  const testRows=[row(1,1),row(2,1,'paid',true),row(3,1,'known')];
  const result=analyze(testRows,100);
  assert.equal(result.gate.recommend,false);
  assert.equal(result.fresh.entered,2);
  assert.equal(result.fresh.eligible.n,2);assert.equal(result.fresh.changing.n,1);
  assert.equal(result.prior.entered,1);
  assert.equal(result.intervals.paid,null);
});

test('I14–15 the receipt links the design, scorer, both cohorts and the raw proof',async()=>{
  const {present,assertSame}=await import('../scripts/stock-report.ts');
  const a=await present([row(0,1),row(1,1,'known')],'f'.repeat(64));
  assert.equal(a.input,'f'.repeat(64));
  assert.equal(a.results.checks.length,2);
  assert.equal(a.results.fresh.entered,1);
  assert.doesNotThrow(()=>assertSame(a,structuredClone(a)));
  assert.throws(()=>assertSame(a,{...a,input:'0'.repeat(64)}));
  const moved=structuredClone(a);
  moved.results.fresh.eligible.methods.plan.days++;
  assert.throws(()=>assertSame(a,moved));
  await assert.rejects(()=>present([row(1,1)],'missing'));
});
