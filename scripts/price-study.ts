import assert from 'node:assert/strict';
import {createHash,hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {equalDayPrice,priceRise} from '../src/algorithms/price-threshold.ts';
const names=['floating','sorted','tolerance','exact'] as const;
type Method=typeof names[number];
const summary=()=>({errors:0,misses:0,falseAlarms:0,groupsWithError:0,orderSensitive:0});
const permutations=[[0,1,2,3,4,5,6],[6,5,4,3,2,1,0],[5,3,1,4,2,6,0],[0,2,6,4,1,3,5]];
const tolerance=1e-9;

function run(levels:number,unit:number){
  const methods=Object.fromEntries(names.map(k=>[k,summary()])) as Record<Method,ReturnType<typeof summary>>;
  const digest=createHash('sha256');
  const examples:Array<{base:number;signedUnits:number;expected:boolean;method:Method;outcomes:boolean[]}>=[];
  const seen=new Set<Method>();
  for(let base=1;base<=levels;base++){
    const b=equalDayPrice(Array.from({length:7},()=>[base]));
    for(const change of [-1,0,1]){
      const center=base*103*(unit/100);
      const cents=unit/100;
      const encoded=[center,center,center,center+change,center,center-cents,center+cents];
      // Construct the oracle on *integer* price ticks before using any decimal arithmetic.
      const expected=100n*encoded.reduce((sum,n)=>sum+BigInt(n),0n)>=103n*BigInt(base)*7n*BigInt(unit);
      assert.equal(expected,change>=0);
      const ratio=(values:number[])=>(values.reduce((s,v)=>s+v,0)/7-base)/base;
      const outcomes=permutations.map(order=>{
        const values=order.map(i=>encoded[i]!/unit);
        const observed=ratio(values);
        const exact=priceRise(b,equalDayPrice(values.map(n=>[n])));
        return {floating:observed>=.03,sorted:ratio(values.toSorted((x,y)=>x-y))>=.03,
          tolerance:observed>=.03-tolerance,exact:!!exact};
      });
      digest.update(JSON.stringify([base,change,expected,outcomes]));
      for(const key of names){
        const record=methods[key],sequence=outcomes.map(o=>o[key]);
        const errors=sequence.filter(x=>x!==expected).length;
        if(errors){
          record.errors+=errors;
          record.groupsWithError++;
          if(expected)record.misses+=errors;else record.falseAlarms+=errors;
          if(!seen.has(key)){
            examples.push({base,signedUnits:change,expected,method:key,outcomes:sequence});seen.add(key);
          }
        }
        if(new Set(sequence).size>1)record.orderSensitive++;
      }
    }
  }
  const groups=levels*3;
  return {unit,groups,permutations:groups*permutations.length,methods,examples,rowsDigest:digest.digest('hex')};
}
export function measurePriceBoundary(levels=2000){
  assert.ok(Number.isSafeInteger(levels)&&levels>=1&&levels<=2000);
  return {levels,orders:permutations,tolerance,cents:run(levels,100),fine:run(levels,10_000_000_000)};
}
if(import.meta.main){
  const arg=process.argv[2];assert.ok(arg==='--check'||arg==='--record');
  const root=new URL('../',import.meta.url);
  const path=new URL('eval/results/price-boundary.json',root);
  const files=['specs/002-operator-reliability/price-boundary.md','scripts/price-study.ts',
    'src/algorithms/price-threshold.ts','src/algorithms/ranking.ts','src/algorithms/funnel-timeline.ts'];
  async function stamp(){return Promise.all(files.map(async f=>[f,hash('sha256',await readFile(new URL(f,root)))]))}
  const before=await stamp(),data=measurePriceBoundary();
  for(const group of [data.cents,data.fine]){
    assert.equal(group.methods.exact.errors+group.methods.exact.orderSensitive,0);
    for(const n of names)assert.equal(group.methods[n].errors,group.methods[n].misses+group.methods[n].falseAlarms);
    console.log(group.unit,group.groups,'groups',group.permutations,'runs');
    console.table(group.methods);
  }
  assert.deepEqual(before,await stamp());
  const payload={schema:'price-threshold-1',source:Object.fromEntries(before),data};
  if(arg==='--record')await writeFile(path,JSON.stringify(payload,null,2)+'\n',{flag:'wx'});
  else assert.deepEqual(payload,JSON.parse(await readFile(path,'utf8')));
}
