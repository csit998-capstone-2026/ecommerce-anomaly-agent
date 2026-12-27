import {test} from 'node:test';
import assert from 'node:assert/strict';
import {choose,project,profileStats,points,passes,blocked,summary,baseMethods,
  type Raw} from '../scripts/market/judge.ts';
import {scenarios,tiers,type Decision,type Scenario} from '../scripts/market/generate.ts';

function fake(primary:Decision,decision:Decision,score:number,keep=true,product=0,scenario:Scenario='visits'):Raw{
  const truth={scenario,before:100,after:62,noPrimary:100,primary,loose:primary,product,tier:tiers[product%3]!,
    undisturbed:100,onset:1,dailyVisitors:30,conversionPct:8};
  const cells=Object.fromEntries(baseMethods.map(k=>[k,{decision,score,reads:'uvom'}])) as Raw['cells'];
  return {id:product+'/'+scenario,truth,cells,stability:{values:[1,1,1,1,1],tail:keep?1:18,total:32,keep},
    costs:{units_sold:1,visitors:1,paid_orders:2,price:3,promotion_active:5,stock_on_hand:8}};
}
const a='traffic_decline',b='conversion_decline',d='defer',e='normal',s='stockout';
test('R352: pilot thresholds are deterministic, keep score ties and never change an unrelated direction',()=>{
  const sample=[fake(a,a,80),fake(b,b,70),fake(d,a,50,false),fake(d,b,30),fake(d,s,20),fake(e,e,0)];
  const cut=choose(sample);
  assert.equal(cut.best,70);
  assert.equal(cut.matched,50);
  assert.deepEqual(choose([...sample].reverse()),cut);
  const projected=sample.map(r=>project(r,cut));
  assert.deepEqual(projected.map(p=>p.stable.decision),[a,b,d,b,s,e]);
  assert.deepEqual(projected.map(p=>p.scoreBest.decision),[a,b,d,d,s,e]);
  assert.deepEqual(projected.map(p=>p.scoreMatched.decision),[a,b,a,d,s,e]);
  assert.deepEqual(projected.map(p=>p.screen.decision),[d,d,d,d,d,e]);
  assert.deepEqual(projected.map(p=>p.adaptive4.decision),[a,b,a,b,s,e]);
  assert.equal(choose([fake(d,b,90)]).best,'block');
  assert.equal(choose([fake(a,a,1)]).best,'retain');
});
test('R353–354: never use hit rate among claims as the primary score or charge a gate extra observations',()=>{
  const raw=[fake(a,a,80),fake(b,d,0),fake(d,a,20,false),fake(d,d,0),fake(e,e,0),fake(s,b,99)];
  const cut=choose(raw);
  const row=profileStats(raw,cut);
  assert.equal(row.n,6);
  assert.equal(row.eligible,3);
  assert.equal(row.methods.adaptive4.correct,3);
  assert.equal(row.methods.adaptive4.wrong,2);
  assert.equal(row.methods.adaptive4.missed,1);
  assert.equal(row.methods.stable.correct,4);
  assert.equal(row.methods.stable.wrong,1);
  assert.equal(row.methods.stable.stated,2);
  assert.equal(row.methods.stable.hit,1);
  assert.equal(row.methods.stable.reads,24);
  assert.equal(row.methods.stable.cost,54);
  assert.equal(row.methods.screen.normal,1);
  const ref=row.methods.adaptive4;
  const candidate={...ref,correct:100,wrong:0};
  assert.ok(passes(ref,candidate,50));
  assert.equal(passes(ref,{...candidate,missed:ref.missed+1},49),false);
  assert.equal(passes(ref,{...candidate,correct:ref.correct},50),false);
  assert.equal(passes(ref,{...candidate,wrong:ref.wrong},50),false);
  assert.equal(points('defer',{decision:a,score:1,reads:'uv'},raw[0]!.costs).wrong,1);
  assert.equal(points('defer',{decision:d,score:0,reads:'uvvssm'},raw[0]!.costs).cost,24);
  assert.throws(()=>points('defer',{decision:a,score:1,reads:'uvvv'},raw[0]!.costs));
  assert.throws(()=>points('defer',{decision:a,score:1,reads:'qu'},raw[0]!.costs));
});
test('R353: group by product first, freeze strata sizes and use paired resampling across all conditions',()=>{
  const small=blocked([[1],[3],[5]],300);
  assert.deepEqual(small,{value:3,low:3,high:3});
  const varied=blocked([[1,5],[3,3],[0,4]],2000);
  assert.equal(varied.value,2.666667);
  assert.ok(varied.low<varied.value&&varied.high>varied.value);
  assert.deepEqual(varied,blocked([[1,5],[3,3],[0,4]],2000));
  assert.throws(()=>blocked([[],[1],[1]],2000));
  const rows=Array.from({length:6},(_,p)=>scenarios.map(scenario=>fake(d,a,8,false,p,scenario))).flat();
  const result=summary(rows,choose(rows));
  assert.equal(result.products,6);
  assert.equal(result.all.n,6*13);
  assert.equal(result.byTier.low.n,2*13);
  assert.equal(result.byScenario.visits.n,6);
  assert.equal(result.tables.stable.defer.defer,78);
  assert.equal(result.tables.stable.defer.normal,0);
  assert.equal(result.all.methods.stable.correct,78);
  assert.equal(result.all.methods.adaptive4.wrong,78);
  assert.equal(result.all.methods.stable.cost,78*9);
  assert.deepEqual(result.pairs.stability.correct,{value:1,low:1,high:1});
  assert.equal(result.criteria.candidate,false);
  assert.throws(()=>summary(rows.slice(1),choose(rows)));
  assert.throws(()=>summary([...rows,rows[0]!],choose(rows)));
});
