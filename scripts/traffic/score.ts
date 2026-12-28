import assert from 'node:assert/strict';

type Period={count:number;units:number;visitors:number};
type Day={weekday:number;units:number;visitors:number};
type Sheet={status:string;week:Period[];days:(Day&{closed:boolean;delta:number})[];history:Day[];
  beforeUnits:number;beforeVisitors:number;units:number;allVisitors:number;visitors:number;additions:number;estimate:number};

export const knownWeights=[0,.25,.5,.75,1] as const;
export function estimate(data:Sheet){
  assert.equal(data.status,'ready');
  const global=data.beforeUnits/data.beforeVisitors;
  const q=data.week.map(w=>w.units/w.visitors);
  let variation=0,noise=0;
  const repeated=data.week.every(x=>x.count>1);
  for(const [index,w] of data.week.entries()){
    const share=w.visitors/data.beforeVisitors;
    variation+=share*(q[index]!-global)**2;
    if(!repeated)continue;
    const residual=data.history.filter(d=>d.weekday===index)
      .reduce((sum,d)=>sum+(d.units-q[index]!*d.visitors)**2,0);
    noise+=share*w.count/(w.count-1)*residual/(w.visitors**2);
  }
  // The coefficient measures reproducibility across weeks and has no
  // probabilistic interpretation. The zero coefficient is exactly the baseline.
  const weight=repeated&&variation>Number.EPSILON*(global**2)&&Number.isFinite(noise)
    ? Math.max(0,1-noise/variation):0;
  const open=data.days.filter(d=>!d.closed);
  const prior=open.reduce((sum,d)=>sum+d.delta*q[d.weekday]!,0);
  function fitted(fraction:number){
    if(fraction===0)return data.estimate;
    let observed=0,extra=0;
    for(const day of open){
      const yieldPerVisit=fraction*q[day.weekday]!+(1-fraction)*global;
      observed+=day.visitors*yieldPerVisit;
      extra+=day.delta*yieldPerVisit;
    }
    return observed>0?data.units*extra/observed:data.estimate;
  }
  const rates=knownWeights.map(fitted);
  return {weight,rates,candidate:fitted(weight),prior,whole:data.units*data.additions/data.allVisitors};
}

export type Evidence={expected:number;realized:number;scale:number;estimate:ReturnType<typeof estimate>};
type Products=Evidence[][];
type ErrorScore={normalized:number;mae:number;actual:number;bias:number};
const mean=(v:number[])=>{
  assert.ok(v.length&&v.every(Number.isFinite));
  return v.reduce((a,b)=>a+b,0)/v.length;
};
function meanScores(v:ErrorScore[]){
  return {normalized:mean(v.map(x=>x.normalized)),mae:mean(v.map(x=>x.mae)),
    actual:mean(v.map(x=>x.actual)),bias:mean(v.map(x=>x.bias))};
}
function score(row:Evidence,n:number){
  const {expected,realized,scale}=row;
  assert.ok([n,expected,realized,scale].every(v=>Number.isFinite(v)&&v>=0)&&scale>0);
  const delta=n-expected;
  return {normalized:100*Math.abs(delta)/scale,mae:Math.abs(delta),bias:delta,actual:Math.abs(n-realized)};
}
function measured(products:Products,choose:(r:Evidence['estimate'])=>number){
  return meanScores(products.map(cases=>meanScores(cases.map(r=>score(r,choose(r.estimate))))));
}
export function pick(products:Products){
  const usable=products.filter(group=>group.length);
  const losses=knownWeights.map((_,i)=>measured(usable,r=>r.rates[i]!).normalized);
  const index=losses.indexOf(Math.min(...losses));
  return {index,weight:knownWeights[index],losses};
}
export function statistics(products:Products,index:number){
  assert.ok(Number.isSafeInteger(index)&&index>=0&&index<knownWeights.length);
  const usable=products.filter(group=>group.length);
  for(const rows of usable)for(const row of rows){
    const {rates,weight}=row.estimate;
    assert.ok(rates.length===knownWeights.length&&rates.every(v=>Number.isFinite(v)&&v>=0));
    assert.ok(Number.isFinite(weight)&&weight>=0&&weight<=1);
  }
  const methods=usable.length?{
    zero:measured(usable,()=>0),whole:measured(usable,r=>r.whole),prior:measured(usable,r=>r.prior),
    base:measured(usable,r=>r.rates[0]!),calibrated:measured(usable,r=>r.rates[4]!),
    fixed:measured(usable,r=>r.rates[index]!),adaptive:measured(usable,r=>r.candidate),
  }:null;
  return {products:products.length,usableProducts:usable.length,
    eligible:usable.reduce((n,v)=>n+v.length,0),methods};
}

export function interval(cells:number[][]){
  assert.equal(cells.length,24);
  assert.ok(cells.every(group=>group.length>0&&group.length<=8));
  const flat=cells.flat(),actual=mean(flat);
  let seed=134209;
  const sample=(size:number)=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return Math.floor(size*seed/4294967296);
  };
  const values=Array.from({length:2000},()=>{
    let total=0;
    for(const group of cells)for(let i=0;i<group.length;i++)total+=group[sample(group.length)]!;
    return total/flat.length;
  }).sort((a,b)=>a-b);
  return {mean:actual,low:values[49]!,high:values[1949]!};
}

type Effects={devBase:number;devFixed:number;upperBase:number;upperFixed:number;light:number;flat:number};
export function adoption(d:Effects){
  assert.ok([d.devBase,d.devFixed,d.upperBase,d.upperFixed,d.light,d.flat].every(Number.isFinite));
  const pass={devBase:d.devBase<0,devFixed:d.devFixed<=0,upperBase:d.upperBase<0,
    upperFixed:d.upperFixed<0,light:d.light<=.5,flat:d.flat<=.5};
  const failed=Object.entries(pass).filter(([,ok])=>!ok).map(([k])=>k);
  return {use:!failed.length,failed};
}
