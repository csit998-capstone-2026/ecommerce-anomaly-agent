import {test} from 'node:test';
import assert from 'node:assert/strict';
import {casesFor} from '../scripts/market/generate.ts';
import {contrast,signs,directionReview} from '../scripts/market/robust.ts';

test('R350: exact count contrast respects symmetry and near-ties, including large safe counts',()=>{
  assert.equal(contrast(0n,0n),0);
  assert.equal(contrast(8n,0n),1000000);
  assert.equal(contrast(1n,2n),-333333);
  assert.equal(contrast(10000000000000000000n,10000000000000000001n),0);
  assert.equal(contrast(10000005n,9999995n),1);
  assert.equal(contrast(9999995n,10000005n),-1);
  assert.throws(()=>contrast(-1n,2n));
  for(let x=0n;x<10n;x++)for(let y=0n;y<10n;y++){
    assert.equal(contrast(x,y)+contrast(y,x),0);
    assert.equal(contrast(x,y),contrast(x*111n,y*111n));
  }
});
test('R351: count all sign patterns including ties and compare to a separate iterative enumeration',()=>{
  assert.deepEqual(signs([1,1,1,1,1,1,1]),{tail:1,total:128,keep:true});
  assert.deepEqual(signs([1,1,1,1,1,1,-1]),{tail:8,total:128,keep:true});
  assert.deepEqual(signs([0,0,0,0,0]),{tail:32,total:32,keep:false});
  assert.equal(signs([1,1,1,1]).keep,false);
  assert.throws(()=>signs(Array(8).fill(5)));
  assert.throws(()=>signs([1.5]));
  for(let s=0;s<180;s++){
    const v=Array.from({length:s%8},(_,i)=>((i*i*17+s*(i+1))%31)-16);
    let all=[0];
    for(const step of v)all=all.flatMap(n=>[n-step,n+step]);
    const tail=all.filter(x=>x>=v.reduce((a,b)=>a+b,0)).length;
    assert.deepEqual(signs(v),{tail,total:all.length,keep:v.length>=5&&10*tail<=all.length});
  }
});
test('R350: aggregate by weekday on exact task rows, keep paid denominator and reject partial or ambiguous groups',()=>{
  const {input}=casesFor('development',0)[0]!;
  const {diagnosisCase:d,observations:r}=input;
  for(const row of r){
    const base=row.observedDate<=d.baselineWindow.end;
    if(row.metric==='visitors')row.value=base?200:100;
    if(row.metric==='paid_orders')row.value=base?20:10;
  }
  const traffic=()=>directionReview(d,r,'traffic_decline');
  const checkout=()=>directionReview(d,r,'conversion_decline');
  assert.deepEqual(traffic()?.values,Array(7).fill(333333));
  assert.equal(traffic()?.keep,true);
  assert.equal(checkout()?.keep,false);
  for(const row of r)if(row.metric==='paid_orders'&&row.observedDate>=d.anomalyWindow.start)row.value=5;
  assert.deepEqual(checkout()?.values,Array(7).fill(333333));
  assert.equal(checkout()?.keep,true);
  assert.equal(directionReview(d,r,'price_or_promotion_change'),null);
  assert.equal(directionReview(d,r,'defer'),null);
  const orders=r.filter(row=>row.metric==='paid_orders');
  orders[0]!.status='missing';orders[1]!.sourceUpdatedAt='1990-01-01T00:00:00Z';orders[2]!.caseId='other';
  assert.equal(checkout()?.values.length,4);
  assert.equal(checkout()?.keep,false);
  assert.equal(traffic()?.keep,true);
  const visitors=r.find(row=>row.metric==='visitors')!;
  r.push({...visitors,value:visitors.value!+1,observationId:'conflict'});
  assert.equal(traffic()?.values.length,6);
  assert.deepEqual(directionReview(d,[...r].reverse(),'traffic_decline'),traffic());
  assert.equal(directionReview(d,r.filter(x=>x.metric==='visitors'),'conversion_decline')?.values.length,0);
});
