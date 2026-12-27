import assert from 'node:assert/strict';
import test from 'node:test';
import {parameters,prepare,sealReview,validate,readProof,uciCoverage,stamp} from '../scripts/retail-study.ts';
import {buckets,include,seal} from '../scripts/retail/plan.ts';
import {stores} from '../scripts/retail/read.ts';
import {phases} from '../scripts/retail/case.ts';

const digest='c'.repeat(64);
function fixture(){
  return phases('development').flatMap(n=>stores.map((id,j)=>{
    const cell=buckets(n,id),week=(v:number)=>Array(7).fill(v);
    const add=(sku:string,b:number,a:number,x:number,y:number,z:number)=>include(cell,sku,
      [...[b,b,a,a,x,y,z,z].flatMap(week)]);
    add('first',10,8,10,10,12);add('last',10,8,9,10,7);add('normal',4,4,4,4,4);
    for(let i=0;i<3046;i++)cell.seen.add('unused-'+j+'-'+i);
    cell.zero+=3046;return cell;
  }));
}
const checks={tasks:40,confirmed:40,downloads:40,replays:40,receipts:40,reads:120,strong:0,
  steady:20,later:20,limited:0,below:0,relapse:0,fragile:0};

test('W19/W22: recompute grouped comparisons, split order, URL-free aggregates and immutable evidence link',()=>{
  const cells=fixture(),p=parameters('development',cells,null);
  const {core,samples}=prepare('development',cells,p);
  assert.equal(samples.length,40);assert.ok(samples.every(x=>x.seen.length===42));
  const result=sealReview(digest,core,checks);
  validate(result,digest,null);
  const raw=JSON.stringify(result,null,2)+'\n';
  assert.doesNotMatch(raw,/unused-|run-|FOODS|\/private\/|127\.0\.0\.1|observations/);
  assert.deepEqual(readProof(raw,seal(raw),digest,null),result);
  assert.throws(()=>readProof(raw+' ',seal(raw),digest,null));
  assert.throws(()=>readProof(raw,seal(raw),'b'.repeat(64),null));
  assert.throws(()=>parameters('confirmation',cells,null));
  const locked=parameters('confirmation',[],{digest:seal(raw),parameter:p.parameter});
  assert.deepEqual(locked,{parent:seal(raw),parameter:p.parameter,grid:null});
  for(const step of [
    (v:any)=>v.blocks.reverse(),(v:any)=>v.blocks.splice(2,1),(v:any)=>v.blocks[0].zero++,
    (v:any)=>v.blocks[2].sparse.methods.steady.n++,(v:any)=>v.blocks[1].shop=12,
    (v:any)=>v.totals.main.both.base.stores++,(v:any)=>v.totals.main.overall.methods.steady.n++,
    (v:any)=>v.grid[0].threshold++,(v:any)=>v.parameter.threshold++,(v:any)=>v.parent=digest,
    (v:any)=>v.http.tasks++,(v:any)=>v.http.downloads--,(v:any)=>v.http.strong++,(v:any)=>v.http.steady++,
    (v:any)=>v.http.key='test',(v:any)=>v.localPath='outside',(v:any)=>v.phase='confirmation']){
    const bad=structuredClone(result);step(bad);assert.throws(()=>validate(bad,digest,null));
  }
});
test('W20: use 60 existing public transaction aggregates without assigning zero to missing days',async()=>{
  const r=await uciCoverage();
  assert.equal(r.all,60);assert.equal(r.drops,25);assert.equal(r.drops,r.usable+r.gaps);
  assert.equal(r.unobserved,537);assert.match(await stamp(),/^[a-f0-9]{64}$/);
});

test('W31: run the historical development inspector and reject even a one-field change in the recalibrated record',async()=>{
  const {firstRun,matchEarlier}=await import('../scripts/retail-study.ts');
  const historic=await firstRun();
  assert.equal(historic.stamp,'b418b0f520bee865936901bda90f60e607bfb87bd56eee81d8a9c8c36ae0e01a');
  const fresh={...structuredClone(historic),stamp:await stamp()};
  assert.notEqual(fresh.stamp,historic.stamp);
  await matchEarlier(fresh);
  for(const change of [(v:any)=>v.blocks[0].digest='',(v:any)=>v.parameter.weight=100,
    (v:any)=>v.http.reads++,(v:any)=>v.phase='confirmation']){
    const row=structuredClone(fresh);change(row);
    await assert.rejects(matchEarlier(row));
  }
});
