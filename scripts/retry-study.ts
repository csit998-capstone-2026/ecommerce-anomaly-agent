import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {retrySlots} from './retry-budget/choice.js';
import {summary} from './retry-budget/judge.ts';
import {profile,scenario,schedules,states,legacy,type Batch} from './retry-budget/sample.ts';
import {score,limits,strategies,type Scored} from './retry-budget/score.ts';

export const sha=(x:string|Buffer)=>hash('sha256',x);
type Stage=Batch|'legacy';
const read=(name:string)=>readFile('eval/results/retry-'+name,'utf8');
const format=(x:unknown)=>JSON.stringify(x,null,2)+'\n';
const equal=(a:string,b:string)=>assert.equal(sha(a),sha(b),'Retry inputs or results have changed');
export const seal=(path:string,s:string)=>writeFile(path,s,{flag:'wx'});
export async function plan(){
  const paths=['package-lock.json','scripts/retry-study.ts','scripts/grouped-routing.ts',
    'scripts/paired-routing-study.ts','e2e/retry-budget.test.ts',
    ...['spec','design','experiment'].map(name=>'specs/006-retry-budget/'+name+'.md'),
    ...['choice.js','recommend.ts','sample.ts','score.ts','judge.ts'].map(name=>'scripts/retry-budget/'+name),
    ...['budget','sample','score','judge','store'].map(name=>'test/retry-'+name+'.test.ts')];
  const files=Object.fromEntries(await Promise.all(paths.map(async p=>[p,sha(await readFile(p))]))) as Record<string,string>;
  return {source:(await sourceSnapshot()).sourceSha256,files,schedules,states,strategies,limits,slots:retrySlots,
    legacy:{seed:20261227,n:96,size:48},repeats:2000,seed:843107,
    storage:'Each string under methods names identical values in the same record. First occurrence is always complete.'};
}

// A typical eligible quote gives the same outcome under several comparators.
// Reference an equal record locally. Keep all distinct actions and scores.
function pack(row:Scored){
  const seen=new Map<string,string>();
  const methods=Object.fromEntries(strategies.map(name=>{
    const entry=row.methods[name],key=JSON.stringify(entry),same=seen.get(key);
    if(!same)seen.set(key,name);
    return [name,same??entry];
  }));
  return JSON.stringify({...row,methods})+'\n';
}
function unpack(line:string):Scored{
  const x=JSON.parse(line);
  for(const key of strategies)if(typeof x.methods[key]==='string'){
    const base=x.methods[x.methods[key]];
    assert.ok(base&&typeof base==='object');x.methods[key]=structuredClone(base);
  }
  return x;
}
const count=(batch:Stage)=>batch==='legacy'?96:schedules[batch].n;
export function generate(batch:Stage,n:number=count(batch)){
  assert.ok(Number.isInteger(n)&&n>0&&n<=count(batch));
  const lines=[];
  if(batch==='legacy'){
    for(const p of legacy().slice(0,n))for(const item of [p.independent,p.common])lines.push(pack(score(item)));
  }else{
    for(let i=0;i<n;i++){
      const source=profile(batch,i);
      for(const key of states)lines.push(pack(score(scenario(source,key))));
    }
  }
  return lines.join('');
}
export function verify(text:string,batch:Stage,n:number=count(batch)){
  equal(text,generate(batch,n));
  return text.trimEnd().split('\n').map(unpack);
}

async function run(action:string){
  assert.ok(['--plan','--development','--confirmation','--legacy','--check'].includes(action));
  const header=format(await plan()),stamp=sha(header);
  if(action==='--plan'){
    await seal('eval/results/retry-plan.json',header);console.log('plan',stamp);return;
  }
  equal(await read('plan.json'),header);
  const stages:Stage[]=['development','confirmation','legacy'];
  for(const batch of stages){
    const writing=action==='--'+batch;
    const raw=writing?generate(batch):await read(batch+'.ndjson');
    const data=writing?raw.trimEnd().split('\n').map(unpack):verify(raw,batch);
    assert.ok(data.map(pack).join('')===raw);
    const aggregate=summary(data,count(batch),batch==='legacy');
    const bytes=format({batch,plan:stamp,raw:sha(raw),...aggregate});
    if(writing){
      await seal('eval/results/retry-'+batch+'.ndjson',raw);
      await seal('eval/results/retry-'+batch+'.json',bytes);
    }else equal(await read(batch+'.json'),bytes);
    console.log(batch,aggregate.profiles,aggregate.decision?.passed??'transfer',sha(raw),sha(bytes));
    if(writing)break;
  }
}
if(import.meta.main){
  assert.equal(process.argv.length,3);
  await run(process.argv[2]!);
}
