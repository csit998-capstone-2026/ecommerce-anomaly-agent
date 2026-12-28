import assert from 'node:assert/strict';
import {hash,createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {comparePercent,divide,quantity} from '../src/algorithms/count-ratios.ts';

const tolerance=1e-12;
type Example={input:(string|number)[];strict:boolean;expected:boolean;actual:boolean};
const mistakes=()=>({misses:0,extra:0});
function cohort(){
  const trace=createHash('sha256');
  const totals={groups:0,queries:0,float:mistakes(),epsilon:mistakes(),cross:mistakes(),firstDifference:null as Example|null};
  function record(input:(string|number)[],offset:number,strict:boolean,observed:number,limit:number,sign:number){
    // The oracle uses the perturbation of a constructed equality, independent of the comparison code.
    const expected=strict?offset<0:offset<=0;
    const methods={float:strict?observed<limit:observed<=limit,
      epsilon:strict?observed<limit-tolerance:observed<=limit+tolerance,cross:strict?sign<0:sign<=0};
    totals.queries++;
    for(const key of ['float','epsilon','cross'] as const){
      if(methods[key]!==expected)totals[key][expected?'misses':'extra']++;
    }
    if(methods.float!==expected&&!totals.firstDifference)totals.firstDifference={input,strict,expected,actual:methods.float};
    assert.equal(methods.cross,expected,JSON.stringify(input));
    trace.update(JSON.stringify([input,strict,expected,methods])+'\n');
  }
  return {totals,record,finish:()=>({...totals,digest:trace.digest('hex')})};
}

export function countBoundaries(){
  const daily=cohort(),large=cohort();
  for(const percent of [90,85])for(let days=1;days<=182;days++){
    // Each positive solution satisfies 100*days*current = percent*sum.
    let unit=1;
    while(unit*percent%(100*days))unit++;
    const threshold=unit*percent/(100*days);
    const k=BigInt(Number.MAX_SAFE_INTEGER)*BigInt(days)/BigInt(unit);
    for(let i=1;i<=65;i++){
      const group=i===65?large:daily;
      const step=i===65?k:BigInt(i);
      const sum=step*BigInt(unit),edge=step*BigInt(threshold);
      const base=quantity(sum,days);
      assert.equal(edge*100n*BigInt(days),BigInt(percent)*sum);
      group.totals.groups++;
      for(const offset of [-1,0,1]){
        const current=Number(edge+BigInt(offset));
        assert.ok(Number.isSafeInteger(current));
        const sign=comparePercent(quantity(current),base,percent);
        const observed=Number(sum)/days*(percent/100);
        const input=[days,percent,sum.toString(),current,offset];
        for(const strict of [true,false])group.record(input,offset,strict,current,observed,sign);
      }
    }
  }
  return {daily:daily.finish(),large:large.finish()};
}

export function rateBoundaries(){
  const conversion=cohort(),perVisitor=cohort();
  let combinations=0;
  const visitorLevels=new Set<number>();
  for(let prior=30;prior<=250;prior++)for(let count=5;count<=prior;count++){
    for(let visitors=10;visitors*20<=prior*17;visitors++){
      const equality=17*visitors*count/(20*prior);
      if(!Number.isInteger(equality))continue;
      combinations++;visitorLevels.add(prior);
      conversion.totals.groups++;
      perVisitor.totals.groups++;
      for(const offset of [-1,0,1]){
        const current=equality+offset;
        const input=[prior,count,visitors,current,offset];
        const rate=comparePercent(quantity(current,visitors),quantity(count,prior),85);
        const per=divide(quantity(current,count),quantity(visitors,prior));
        conversion.record(input,offset,false,(current/visitors)/(count/prior),.85,rate);
        perVisitor.record(input,offset,false,(current/count)/(visitors/prior),.85,comparePercent(per,quantity(1),85));
      }
    }
  }
  return {combinations,visitorLevels:visitorLevels.size,conversion:conversion.finish(),perVisitor:perVisitor.finish()};
}
async function signature(){
  const files=['scripts/count-study.ts','specs/002-operator-reliability/count-boundaries.md',
    ...['count-ratios','funnel-timeline','ranking','order-accounting'].map(s=>'src/algorithms/'+s+'.ts')];
  return Object.fromEntries(await Promise.all(files.map(async p=>[p,hash('sha256',await readFile(new URL('../'+p,import.meta.url)))])));
}
if(import.meta.main){
  const flag=process.argv[2];assert.ok(flag==='--record'||flag==='--check');
  const file=new URL('../eval/results/count-boundaries.json',import.meta.url);
  const source=await signature();
  const data={schema:'count-boundaries-1',source,tolerance,scope:'Numerical comparisons only. Daily offsets use both strict and inclusive checks.',
    ...countBoundaries(),...rateBoundaries()};
  assert.deepEqual(source,await signature());
  if(flag==='--record')await writeFile(file,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
  else assert.deepEqual(data,JSON.parse(await readFile(file,'utf8')));
  for(const row of [data.daily,data.large,data.conversion,data.perVisitor])console.log(row.groups,row.queries,row.float,row.epsilon,row.cross);
}
