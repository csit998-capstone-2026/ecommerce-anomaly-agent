import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {buckets,include,finalize} from '../scripts/retail/plan.ts';
import {gradeGrid,choose} from '../scripts/retail/grade.ts';

test('W20: independent raw-day Python rescore agrees for synthetic ties and rejects a polished score',()=>{
  const rows:Record<string,number[]>={};
  for(let i=0;i<85;i++){
    const day=Array.from({length:56},(_,j)=>(j*37+i*17)%31);
    for(let k=14;k<28;k++)day[k]%=4;
    rows['D'+i]=day;
  }
  for(const [k,v] of [['A',0],['B',1],['C',2],['D',3]] as const){
    const day=Array(56).fill(12);day.fill(6,14,28);
    if(v===0){day.fill(0,28,35);day[29]=84}
    if(v===1){day.fill(0,42)}
    if(v===2){day.fill(0,0,14);day[4]=112}
    if(v===3){day.fill(0,0,42);day[1]=1}
    rows[k]=day;
  }
  const sample=buckets(4,'WI_3');
  for(const [sku,raw] of Object.entries(rows))include(sample,sku,raw);
  const grid=gradeGrid(sample.main),p=choose(grid);
  const block=finalize(sample,p);
  const run=()=>spawnSync('python3',['-I','scripts/retail/audit.py','--trial'],{
    input:JSON.stringify({rows,block,grid,parameter:p}),encoding:'utf8',timeout:10_000});
  const ok=run();
  assert.equal(ok.status,0,ok.stderr);assert.match(ok.stdout,/verified/);
  block.main.methods.steady.both++;
  const fail=run();assert.notEqual(fail.status,0);assert.doesNotMatch(fail.stderr,/FOODS|\[\d+,|D21/);
});
