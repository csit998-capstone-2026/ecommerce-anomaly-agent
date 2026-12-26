import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { hash } from 'node:crypto';
import { planRead } from '../src/algorithms/read-routing.ts';
import { pairedBootstrapDifferences } from '../eval/modules-4-5.ts';

const seed=998310;
const scenarios=['tradeoff','single','inaccurate','correlated','once','unavailable'] as const;
export const strategies=['fixed','cheap','reliable','ratio','plan'] as const;
type Mode=typeof strategies[number];
type Option={id:string;cost:number;p:number};
interface Draw {
  profile:number;request:number;scenario:typeof scenarios[number];budget:number;
  options:Option[];outcomes:Record<string,boolean>;
}

export function routingDraw():Draw[]{
  let state=seed;
  function rng(){
    state^=state<<13; state^=state>>>17; state^=state<<5;
    return (state>>>0)/4294967296;
  }
  const rows:Draw[]=[];
  for(let profile=0;profile<64;profile++){
    const path=(id:string,cost:number,p:number)=>({id,cost,p:Math.round(p*10000)/10000});
    const pool=[path('a',1+Math.floor(rng()*3),.5+.32*rng()),
      path('b',3+Math.floor(rng()*3),.79+.18*rng()),
      path('c',6+Math.floor(rng()*3),.94+.055*rng()),
      path('d',9+Math.floor(rng()*5),.98+.019*rng())];
    for(let i=pool.length-1;i>0;i--){
      const j=Math.floor(rng()*(i+1)); [pool[i],pool[j]]=[pool[j]!,pool[i]!];
    }
    const cap=9+Math.floor(rng()*7);
    for(let request=0;request<32;request++){
      const shock=rng();
      const chance=pool.map(()=>rng());
      for(const scenario of scenarios){
        const offers=pool.map((x,k)=>scenario==='inaccurate'?{...x,p:pool[3-k]!.p}:x);
        const options=scenario==='single'?offers.slice(0,1):scenario==='unavailable'?
          offers.filter((_,i)=>(request+profile+i)%3===0):offers;
        // In the common-shock control the marginals are unchanged but independence fails.
        const outcomes=Object.fromEntries(pool.map((x,k)=>[x.id,(scenario==='correlated'?shock:chance[k]!)<x.p]));
        const budget=scenario==='once'?Math.min(...offers.map(x=>x.cost)):cap;
        rows.push({scenario,profile,request,options,budget,outcomes});
      }
    }
  }
  return rows;
}

function pick(options:Option[],remaining:number,attempts:number,policy:Mode){
  if(policy==='plan')return planRead(options,remaining,attempts)?.ids[0];
  const key=(x:Option)=>policy==='cheap'?x.cost:policy==='reliable'?-x.p:policy==='ratio'?x.cost/x.p:0;
  return options.toSorted((a,b)=>key(a)-key(b))[0]?.id;
}

export function routingTrial(row:Draw,mode:Mode) {
  const attempts:string[]=[];
  let cost=0,success=false;
  while(!success&&attempts.length<2){
    const available=row.options.filter(o=>!attempts.includes(o.id)&&o.cost<=row.budget-cost);
    const next=pick(available,row.budget-cost,2-attempts.length,mode);
    if(!next)break;
    const chosen=available.find(x=>x.id===next);
    assert.ok(chosen);
    attempts.push(next);
    cost+=chosen.cost;
    assert.ok(cost<=row.budget);
    success=row.outcomes[next]!;
  }
  return {success,cost,attempts};
}

const round=(n:number)=>Math.round(n*10000)/10000;
function group(data:Draw[]){
  const counts=new Map<Mode,{n:number;cost:number;good:number;calls:number}[]>();
  const methods=Object.fromEntries(strategies.map(method=>{
    const profiles=Array.from({length:64},()=>({n:0,cost:0,good:0,calls:0}));
    for(const row of data){
      const result=routingTrial(row,method);
      const p=profiles[row.profile]!;
      p.n++;p.good+=Number(result.success);p.cost+=result.cost;p.calls+=result.attempts.length;
    }
    counts.set(method,profiles);
    const sum=(field:'cost'|'calls'|'good')=>profiles.reduce((n,p)=>n+p[field],0);
    const good=sum('good');
    return [method,{good,failed:data.length-good,rate:round(good/data.length),calls:sum('calls'),
      cost:sum('cost'),meanCost:round(sum('cost')/data.length),meanCalls:round(sum('calls')/data.length)}];
  }));
  const paired=Object.fromEntries(strategies.slice(0,-1).map(mode=>{
    const value=(method:Mode,field:'good'|'cost')=>counts.get(method)!.map(p=>p[field]/p.n);
    const interval=(field:'good'|'cost')=>pairedBootstrapDifferences(value(mode,field),value('plan',field));
    return [mode,{rate95:interval('good'),cost95:interval('cost')}];
  }));
  return {n:data.length,methods,paired};
}
export function routingStudy(){
  const sample=routingDraw();
  return {seed,scope:'Simulation only. Matched offers, cap, outcomes and ≤2 attempts. Paired 95% percentile intervals over 64 profiles. Differences are plan minus comparator.',
    sampleHash:hash('sha256',JSON.stringify(sample)),
    scenarios:Object.fromEntries(scenarios.map(name=>[name,group(sample.filter(x=>x.scenario===name))])),
    all:group(sample)};
}
if(import.meta.main){
  const output=new URL('../eval/results/routing-study.json',import.meta.url);
  const result=routingStudy();
  if(process.argv[2]==='--check')assert.deepEqual(result,JSON.parse(await readFile(output,'utf8')));
  else{
    assert.equal(process.argv[2],undefined);
    await writeFile(output,JSON.stringify(result,null,2)+'\n');
  }
  console.table(result.all.methods);
  console.table(Object.entries(result.scenarios).map(([s,g])=>({s,
    ...Object.fromEntries(strategies.map(m=>[m,g.methods[m].rate+' / '+g.methods[m].meanCost]))})));
}
