import {test} from 'node:test';
import assert from 'node:assert/strict';
import {splitSales} from '../web/evidence-reader.js';

const split=(before:number[],after:number[],scale=1)=>splitSales(before.map(BigInt),after.map(BigInt),BigInt(scale));
type Part={from:string;to:string;effect:string;low:string;high:string;trend:number};
const effects=(r:{parts:Part[]})=>r.parts.map(x=>x.effect);

test('R366: average over replacement orders; apportion the last cent by exact remainders and stable index',()=>{
  const r=split([100,25,50],[80,16,24]);
  assert.deepEqual([r.standardized,r.measured,r.net],['50.00','24.00','-26.00']);
  assert.deepEqual(r.parts,[
    {from:'100.00',to:'80.00',effect:'-7.91',low:'-10.00',high:'-6.00',trend:-1},
    {from:'25.00',to:'20.00',effect:'-7.92',low:'-10.00',high:'-6.00',trend:-1},
    {from:'2.00',to:'1.50',effect:'-10.17',low:'-12.50',high:'-8.00',trend:-1},
  ]);
  assert.deepEqual(effects(split([341,30,37],[234,21,29])),['-12.43','0.66','3.77']);
  assert.deepEqual(effects(split([5,3,5],[4,1,3])),['-0.95','-3.64','2.59']);
});

test('R365–367: isolated changes, exact offsets, more orders than visitors and zero divisor refusal',()=>{
  const start=[100,10,20];
  for(const [end,focus] of [[[50,5,10],0],[[100,5,10],1],[[100,10,10],2]] as const){
    assert.deepEqual(effects(split(start,[...end])),[0,1,2].map(i=>i===focus?'-10.00':'0.00'));
  }
  assert.deepEqual(effects(split(start,[80,16,20])),['-4.75','14.75','-10.00']);
  assert.deepEqual(split([40,60,120],[40,40,80]).parts[1].from,'150.00');
  for(const bad of [[0,1,1],[100,0,0],[1,4,3],[-10,-1,-2],[]]){
    assert.equal(split(start,bad),null);
    assert.equal(split(bad,start),null);
  }
  assert.equal(split(start,start,0),null);
});

test('R366: decimal ties, huge totals, and changes smaller than display precision',()=>{
  const half=split([401,200,201],[400,200,200],200);
  assert.equal(half.standardized,'1.01');assert.equal(half.net,'-0.01');
  assert.equal(half.parts.reduce((s:number,p:Part)=>s+Number(p.effect),0),-.01);
  const k=BigInt(Number.MAX_SAFE_INTEGER)*366n;
  const fine=splitSales([k,k,k],[k-1n,k,k]);
  assert.equal(fine.parts[0].from,k+'.00');
  assert.equal(fine.parts[0].to,(k-1n)+'.00');
  assert.equal(fine.parts[0].effect,'-1.00');
  assert.equal(fine.parts[1].effect,'1.00');
  assert.equal(fine.parts[1].trend,1);
  assert.equal(fine.parts[1].from,fine.parts[1].to);
  assert.equal(fine.net,'0.00');
  const sub=split([1000,1,1],[999,1,1]);
  assert.deepEqual(effects(sub),['0.00','0.00','0.00']);
  assert.equal(sub.parts[0].trend,-1);
  assert.equal(sub.parts[1].trend,1);
});

test('R369: independent floating path oracle on 480 small pairs with unequal weighting',()=>{
  let seed=26793;
  function positive(){seed=seed*48271%2147483647;return seed%72+5}
  const make=()=>{const o=positive();return [positive(),o,o+positive()]};
  for(let i=0;i<480;i++){
    const a=make(),b=make(),n=positive();
    const r=split(a,b.map(v=>v*n),n);
    const convert=([v,o,u]:number[])=>[v,o/v,u/o];
    const first=convert(a);first[0]/=n;
    const last=convert(b);
    const sub=[[],[],[]] as number[][];
    const product=([v,o,u]:number[])=>v*o*u;
    for(const x of [0,1,2])for(const y of [0,1,2]){
      if(x===y)continue;
      const current=[...first];
      for(const k of [x,y,3-x-y]){
        const previous=product(current);current[k]=last[k];
        sub[k].push(product(current)-previous);
      }
    }
    for(const [j,v] of sub.entries()){
      const p=r.parts[j],avg=v.reduce((sum,x)=>sum+x,0)/6;
      assert.ok(Math.abs(avg-Number(p.effect))<.01000001);
      assert.ok(Math.abs(Math.min(...v)-Number(p.low))<.00500001);
      assert.ok(Math.abs(Math.max(...v)-Number(p.high))<.00500001);
      assert.equal(p.trend,Math.abs(avg)<1e-10?0:Math.sign(avg));
    }
    const cents=(s:string)=>BigInt(s.replace('.',''));
    assert.equal(effects(r).map(cents).reduce((s,x)=>s+x,0n),cents(r.net));
    assert.equal(cents(r.measured)-cents(r.standardized),cents(r.net));
    assert.ok(!JSON.stringify(r).includes('"-0.00"'));
  }
});
