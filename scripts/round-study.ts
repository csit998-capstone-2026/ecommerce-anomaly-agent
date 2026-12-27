import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {batches,conditions,type Batch} from './rounds/simulate.ts';
import {storeWeek} from './rounds/simulate.ts';
import {adopt,choose,controls,methods,paired,record,sizes,totals} from './rounds/judge.ts';

const digest=(bytes:string|Buffer)=>hash('sha256',bytes);
const line=(v:unknown)=>JSON.stringify(v)+'\n';
const format=(v:unknown)=>JSON.stringify(v,null,2)+'\n';
const path=(name:string)=>'eval/results/rounds-'+name;
const get=(name:string)=>readFile(path(name),'utf8');
export const seal=(file:string,bytes:string)=>writeFile(file,bytes,{flag:'wx'});
export function assertIdentical(a:string,b:string){
  assert.equal(digest(a),digest(b),'priority plan, input, order or derived table differs');
}
export async function locked(){
  const names=['package-lock.json','web/daily-csv.js','scripts/round-study.ts',
    ...['spec','design','experiment'].map(name=>'specs/005-store-rounds/'+name+'.md'),
    ...['screen.js','simulate.ts','judge.ts'].map(name=>'scripts/rounds/'+name),
    ...['screen','simulation','judge','record'].map(name=>'test/round-'+name+'.test.ts')];
  const files=Object.fromEntries(await Promise.all(names.map(async p=>[p,digest(await readFile(p))]))) as Record<string,string>;
  return {version:1,stores:batches,scenarios:conditions,methods,controls,sizes,primary:3,
    repeats:2000,seed:819298,unitsPerItem:10000000,files};
}
type Row=ReturnType<typeof record>;
export function rowsFor(batch:Batch,n=batches[batch].n){
  const rows:Row[]=[];
  for(let id=0;id<n;id++){
    const data=storeWeek(batch,id);
    for(const c of conditions)rows.push(record(id,c,data[c]));
  }
  return rows;
}
export function reconstruct(bytes:string,batch:Batch,n=batches[batch].n){
  const rows=rowsFor(batch,n);
  assertIdentical(bytes,rows.map(line).join(''));
  return rows;
}
function summarize(rows:Row[]){
  assert.ok(rows.length>0&&rows.length%(conditions.length*4)===0);
  for(const [n,row] of rows.entries()){
    assert.equal(row.store,Math.floor(n/conditions.length));
    assert.equal(row.scenario,conditions[n%conditions.length]);
  }
  const subset=(key:typeof conditions[number])=>rows.filter(r=>r.scenario===key);
  const result=(key:typeof conditions[number])=>{
    const entries=subset(key);
    return {1:totals(entries,1),3:totals(entries,3),5:totals(entries,5)};
  };
  return {mix:result('mix'),spike:result('spike'),persistent:result('persistent'),late:result('late'),common:result('common')};
}
type Scores=ReturnType<typeof summarize>;
type Reference={control:typeof controls[number];results:Scores;raw:string;batch:Batch};
export function rollup(rows:Row[],batch:Batch,stamp:string,dev?:Reference){
  const results=summarize(rows);
  if(batch==='confirmation')assert.ok(dev&&dev.batch==='development');
  else assert.equal(dev,undefined);
  const control=dev?.control??choose(results.mix[3]);
  const main=rows.filter(x=>x.scenario==='mix');
  const comparisons=[paired(main,'volume',3),paired(main,control,3)];
  return {batch,plan:stamp,raw:digest(rows.map(line).join('')),selectionSource:dev?.raw??null,
    ticksPerItem:10000000,results,control,comparisons,adopt:dev?adopt({
      development:dev.results.mix[3].scores,confirmation:results.mix[3].scores,fixed:control,
      intervals:comparisons.map(v=>v.interval),pressure:conditions.slice(1).map(c=>results[c][3].scores)
    }):null};
}

async function run(cmd:string){
  assert.ok(['--plan','--development','--confirmation','--check'].includes(cmd));
  const plan=format(await locked());
  if(cmd==='--plan'){
    await seal(path('plan.json'),plan);console.log('store rounds plan',digest(plan));return;
  }
  assertIdentical(await get('plan.json'),plan);
  async function stage(batch:Batch,dev?:Reference){
    const writing=cmd==='--'+batch;
    const rows=writing?rowsFor(batch):reconstruct(await get(batch+'.ndjson'),batch);
    const answer=rollup(rows,batch,digest(plan),dev);
    const bytes=format(answer);
    if(writing){
      await seal(path(batch+'.ndjson'),rows.map(line).join(''));
      await seal(path(batch+'.json'),bytes);
    }else assertIdentical(await get(batch+'.json'),bytes);
    console.log(batch,rows.length,answer.control,answer.adopt,answer.raw,digest(bytes));
    return answer;
  }
  const dev=await stage('development');
  if(cmd!=='--development')await stage('confirmation',dev);
}
if(import.meta.main)await run(process.argv[2]!);
