import {test} from 'node:test';
import assert from 'node:assert/strict';
import {visitorSheet} from '../web/review-sheet.js';
import {estimate,knownWeights,pick,statistics,interval,adoption} from '../scripts/traffic/score.ts';

function synthetic(repeat=true){
  const day=(n:number)=>new Date(Date.UTC(2024,0,n+1)).toISOString().slice(0,10);
  const series=Array.from({length:21},(_,i)=>{
    const weekday=i%7;
    let units_sold=weekday===0?20:10;
    if(!repeat&&i>=7&&i<14)units_sold=weekday===1?20:10;
    if(i>=14)units_sold=weekday===0?6:5;
    return {date:day(i),visitors:i<14?100:weekday===0?30:50,units_sold,stock_on_hand:100,
      metricStates:{units_sold:'ok',visitors:'ok',stock_on_hand:'ok'}};
  });
  return visitorSheet({series,run:{baselineWindow:{start:day(0),end:day(13)},anomalyWindow:{start:day(14),end:day(20)},
    queriedMetrics:['units_sold','visitors','stock_on_hand']}});
}
const close=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-10,JSON.stringify([a,b]));
test('R526–529: exact comparative rates for a recurring weekly pattern and a noisy one',()=>{
  const r=synthetic();
  const s=estimate(r);
  assert.deepEqual(knownWeights,[0,.25,.5,.75,1]);
  assert.equal(s.weight,1);
  assert.equal(s.rates.length,5);
  close(s.rates[0],r.estimate);
  close(s.rates[4],44);
  close(s.candidate,44);
  close(s.prior,44);
  close(s.whole,36*370/330);
  close(s.rates[2],36*((370*80/700+44)/2)/((330*80/700+36)/2));
  const noisy=estimate(synthetic(false));
  assert.equal(noisy.weight,0);close(noisy.candidate,noisy.rates[0]);
  const flat=synthetic();for(const w of flat.week)w.units=20;
  flat.beforeUnits=140;
  for(const d of flat.history)d.units=10;
  assert.equal(estimate(flat).weight,0);
  assert.throws(()=>estimate({status:'coverage'}));
});

test('R530: if a weekday rate has no support in observed traffic, return the in-stock estimate',()=>{
  const x=synthetic();
  x.week.forEach((w:any)=>w.units=0);x.week[1].units=20;
  for(const r of x.days)if(r.weekday===1)r.visitors=0;
  assert.equal(estimate(x).rates[4],x.estimate);
});

const row=(expected:number,predicted:number[],scale=100)=>({expected,realized:expected+2,scale,
  estimate:{weight:.7,rates:predicted,whole:predicted[0],prior:predicted[4],candidate:predicted[1]}});
test('R534: each product gets one vote even if some have more calculable scenarios',()=>{
  const a=row(1,[1,0,1,1,1]),b=row(2,[0,2,3,6,7]);
  const values=statistics([[a,a,a],[b],[]],1);
  assert.deepEqual([values.products,values.usableProducts,values.eligible],[3,2,4]);
  assert.equal(values.methods.base.normalized,1);
  assert.equal(values.methods.adaptive.normalized,.5);
  assert.equal(values.methods.adaptive.mae,.5);
  assert.equal(values.methods.adaptive.bias,-.5);
  assert.equal(values.methods.adaptive.actual,2.5);
  assert.equal(pick([[a,a,a],[b],[]]).index,1);
  assert.equal(pick([[a]]).index,0);
  assert.equal(statistics([[]],0).methods,null);
  assert.throws(()=>pick([[]]));
  assert.throws(()=>statistics([[row(2,[0,1,2,3,4],0)]],1));
  assert.throws(()=>statistics([[row(2,[1,1,NaN,0,0])]],2));
  assert.throws(()=>statistics([[b]],6));
});
test('R535,R536: bootstrap uses matched products within their cells, all adoption conditions are necessary',()=>{
  const cells=Array.from({length:24},(_,i)=>[-i,-i,-i,-i,-i,-i,-i,-i]);
  assert.deepEqual(interval(cells),{mean:-11.5,low:-11.5,high:-11.5});
  const varied=cells.map(a=>a.map((v,i)=>v+i));
  const r=interval(varied);assert.deepEqual(r,interval(varied));
  assert.equal(r.mean,-8);assert.ok(r.low<r.mean&&r.high>r.mean);
  assert.throws(()=>interval([[],...varied]));
  assert.throws(()=>interval([]));
  const pass={devBase:-.1,devFixed:0,upperBase:-.01,upperFixed:-.1,light:.5,flat:.5};
  assert.equal(adoption(pass).use,true);
  for(const [k,v] of Object.entries({devBase:0,devFixed:.01,upperBase:0,upperFixed:0,light:.501,flat:.501})){
    const failed=adoption({...pass,[k]:v});
    assert.equal(failed.use,false);assert.deepEqual(failed.failed,[k]);
  }
  assert.throws(()=>adoption({...pass,upperBase:Infinity}));
});
