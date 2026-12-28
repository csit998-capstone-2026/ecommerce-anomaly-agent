import assert from 'node:assert/strict';
import {hash,createHash} from 'node:crypto';
import {writeFile,readFile} from 'node:fs/promises';
import * as csv from '../web/daily-csv.js';
import {scanStore} from './rounds/screen.js';
import {calendar,fixtures,batches,regimes,type Batch,type Mode} from './rounds/fixtures.ts';
import {score,proposals,methods,comparePairs,gate,type Score,type Method} from './rounds/allocation-eval.ts';

const calendarFile='data/uci-replay/daily.csv';
const source=(key:string)=>'eval/results/allocation-'+key+'.json';
const text=(v:unknown)=>JSON.stringify(v)+'\n';
const digest=(body:string|Buffer)=>hash('sha256',body);
export const identify=(v:unknown)=>digest(text(v));
export const writeOnce=(path:string,v:unknown)=>writeFile(path,text(v),{flag:'wx'});
export async function identical(path:string,v:unknown){
  assert.equal(digest(await readFile(path)),identify(v),'Changed evidence: '+path);
}
export async function lock(){
  const files=[calendarFile,'package-lock.json','web/daily-csv.js','scripts/allocation-study.ts',
    ...['screen.js','allocation.js','simulate.ts','fixtures.ts','allocation-eval.ts'].map(x=>'scripts/rounds/'+x),
    ...['allocation','allocation-study'].map(x=>'specs/005-store-rounds/'+x+'.md'),
    ...['allocation-flow','round-allocation-study','round-allocation'].map(x=>'test/'+x+'.test.ts')];
  return {batches,regimes,methods,main:{slots:3,pct:90,mode:'mixed'},files:Object.fromEntries(
    await Promise.all(files.map(async file=>[file,digest(await readFile(file))])))};
}
type Plan=Awaited<ReturnType<typeof lock>>;
type Aggregate={mode:Mode;slots:number;pct:number;n:number;limit:number;states:number;enumerated:number;
  changed:number;tiedGain:number;different:number;metrics:Record<Method,Score>};
const zero=(mode:Mode,slots:number,pct:number):Aggregate=>({mode,slots,pct,n:0,limit:0,states:0,enumerated:0,
  changed:0,tiedGain:0,different:0,metrics:Object.fromEntries(methods.map(m=>[m,{units:0,remaining:0,lost:0,net:0,meets:0}])) as Aggregate['metrics']});
function add(t:Aggregate,v:ReturnType<typeof proposals>[number],s:Aggregate['metrics']){
  t.n++;
  const changed=(key:Method)=>v.choices[key].some((name,i)=>v.choices.plan[i]!==name);
  t.changed+=+changed('volume');
  t.different+=+changed('swap');t.tiedGain+=+(changed('swap')&&s.plan.remaining===s.swap.remaining);
  t.states+=v.states;t.enumerated+=v.enumerated;t.limit+=+!v.exact;
  for(const m of methods){
    const count=t.metrics[m],next=s[m];
    for(const f of ['units','remaining','lost','net','meets'] as const)count[f]+=next[f];
  }
}
type Primary={store:number;input:string;eligible:number;required:number;states:number;enumerated:number;
  choices:Record<Method,string[]>;metrics:Record<Method,Score>};
export function runBatch(batch:Batch,design:Plan,n=batches[batch].n){
  assert.ok(n>0&&n%4===0&&n<=batches[batch].n);
  const detail:Primary[]=[],table=new Map<string,Aggregate>(),seal=createHash('sha256');
  for(let store=0;store<n;store++){
    const bank=fixtures(batch,store);
    // Complete the selection before reading the third week. Order is unchanged
    // when the observed fortnight is equal but next week's outcome differs.
    const seen=new Map<string,ReturnType<typeof proposals>>();
    for(const mode of regimes){
      const series=bank[mode],input=digest(series.text);
      const {candidates}=scanStore(series.text,csv);
      const options=proposals(candidates);
      if(seen.has(input))assert.deepEqual(options,seen.get(input));
      seen.set(input,options);
      for(const v of options){
        const k=[mode,v.slots,v.pct].join('-');
        const target=table.get(k)??zero(mode,v.slots,v.pct);
        const metrics=score(v,candidates,series.truth);
        add(target,v,metrics);table.set(k,target);
        seal.update(text({store,mode,input,eligible:candidates.length,...v,metrics}));
        if(mode==='mixed'&&v.slots===3&&v.pct===90)detail.push({store,input,eligible:candidates.length,
          required:v.required,states:v.states,enumerated:v.enumerated,choices:v.choices,metrics});
      }
    }
  }
  const rows=Array.from(table.values());
  assert.equal(rows.length,60);assert.ok(rows.every(r=>r.n===n&&r.metrics.plan.meets===n));
  assert.equal(detail.length,n);
  const compare=(name:Method)=>comparePairs(detail.map(v=>v.metrics.plan.lost),detail.map(v=>v.metrics[name].lost));
  return {plan:identify(design),batch,n,trace:seal.digest('hex'),rows,detail,
    pairs:{volume:compare('volume'),swap:compare('swap'),fallback:compare('fallback')}};
}
type Result=ReturnType<typeof runBatch>;
export function pairWith(dev:Result,confirm:Result){
  assert.equal(dev.batch,'development');assert.equal(confirm.batch,'confirmation');assert.equal(dev.plan,confirm.plan);
  const rows=confirm.rows.filter(r=>r.mode!=='mixed'&&r.slots===3&&r.pct===90);
  assert.equal(rows.length,4);
  const ratios=rows.map(r=>({mode:r.mode,ratio:r.metrics.volume.lost?r.metrics.plan.lost/r.metrics.volume.lost:0}));
  const fallbacks=[...dev.rows,...confirm.rows].reduce((a,t)=>a+t.limit,0);
  return {plan:dev.plan,pilot:dev.pairs,confirmation:confirm.pairs,ratios,fallbacks,
    consider:gate(Object.values(dev.pairs),Object.values(confirm.pairs),ratios.map(r=>r.ratio),fallbacks)};
}
async function main(cmd:string){
  const plan=await lock();
  const step=async(key:string,value:unknown)=>{
    if(cmd==='--'+key)await writeOnce(source(key),value);
    await identical(source(key),value);
    console.log(key,identify(value));
  };
  await step('plan',plan);
  if(cmd==='--plan')return;
  const dev=runBatch('development',plan);
  await step('development',dev);
  if(cmd==='--development')return;
  const confirmation=runBatch('confirmation',plan);
  const decision=pairWith(dev,confirmation);
  const payload={...confirmation,decision,calendar:calendar(await readFile(calendarFile,'utf8'))};
  await step('confirmation',payload);
  assert.deepEqual(await lock(),plan);
  console.log(JSON.stringify(decision));
}
if(import.meta.main){
  const cmd=process.argv[2]!;
  assert.ok(process.argv.length===3&&['--plan','--development','--confirmation','--check'].includes(cmd));
  await main(cmd);
}
