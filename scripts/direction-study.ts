import assert from 'node:assert/strict';
import {hash,createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {casesFor} from './market/generate.ts';
import {config,products,type Example,type Split} from './direction/generate.ts';
import {runPair,type Pair} from './direction/read.ts';
import {calibrate,checks,decide,totals,flags,intervals,type Trial,type Cuts,type Method} from './direction/judge.ts';
import {validateBusinessDataset} from '../src/data/json-tools.ts';

type Batch=Split|'legacy';
type Entry={input:Example['input'];identity:Omit<Trial,'full'|'adaptive'|'extra'>};
const groups:Batch[]=['development','confirmation','legacy'];
const tick=(v:unknown)=>JSON.stringify(v)+'\n';
export const sha=(raw:string|Buffer)=>hash('sha256',raw);
export const fresh=(f:string,content:string)=>writeFile(f,content,{flag:'wx'});
const path=(key:string)=>'eval/results/direction-'+key;
const get=(k:string)=>readFile(path(k),'utf8');
const legacyFile='eval/results/market-confirmation.json';
const revision='single-direction-1';
const exact=(row:object,s:string)=>assert.deepEqual(Object.keys(row).sort(),s.split(' ').sort());

function* collect(batch:Batch):Generator<Entry>{
  if(batch==='legacy'){
    for(let product=0;product<96;product++){
      for(const {input,costs,truth} of casesFor('confirmation',product)){
        const {scenario,primary,loose,tier}=truth;
        yield {input,identity:{id:input.diagnosisCase.caseId,costs,primary,loose,product,
          stratum:['low','medium','high'].indexOf(tier),scenario}};
      }
    }
  }else{
    for(const set of products(batch)){
      for(const {input,costs,answer} of set){
        const {product,stratum,scenario,primary,loose}=answer;
        yield {input,identity:{id:input.diagnosisCase.caseId,costs,primary,loose,product,stratum,scenario}};
      }
    }
  }
}
const count=(batch:Batch)=>batch==='legacy'?1248:config[batch].products*18;
async function plan(){
  const files=[legacyFile,'scripts/market/generate.ts','package-lock.json',
    ...['spec','design','experiment'].map(k=>'specs/004-direction-review/'+k+'.md'),
    'scripts/direction-study.ts','scripts/direction/signal.js',
    ...['read','generate','judge'].map(k=>'scripts/direction/'+k+'.ts'),
    ...['inputs','judge','read','signal','study'].map(k=>'test/direction-'+k+'.test.ts')];
  const sources=Object.fromEntries(await Promise.all(files.map(async f=>[f,sha(await readFile(f))])));
  const ids=new Set<string>();
  const populations=groups.map(batch=>{
    let n=0;
    const inputs=createHash('sha256'),answers=createHash('sha256');
    for(const {identity,input} of collect(batch)){
      validateBusinessDataset(input);
      const {costs,...reference}=identity;
      assert.ok(!ids.has(identity.id));ids.add(identity.id);
      inputs.update(tick({input,costs}));answers.update(tick(reference));n++;
    }
    assert.equal(n,count(batch));
    return {batch,n,inputs:inputs.digest('hex'),answers:answers.digest('hex')};
  });
  return {revision,engine:(await sourceSnapshot()).sourceSha256,sources,populations};
}
export function assertPlan(expected:object,raw:string){
  assert.equal(sha(raw),sha(tick(expected)),'Review plan, cases, or implementation has changed');
}
export function checkRecord(r:Trial,expected:Entry['identity']){
  const {full,adaptive,extra,...identity}=r;
  assert.deepEqual(identity,expected);
  if('extra' in r)assert.ok(extra);
  for(const c of [full,adaptive,...extra?[extra]:[]]){
    exact(c,'reads score decision signals');
    exact(c.signals,'tag orders joint late dualVotes stockVotes ask possible');
  }
  checks(r);
}
type Locked={id:string;truth:Entry['identity'];costs:Trial['costs'];cells:Record<string,unknown>};
export function validateLegacy(r:Trial,locked:Locked){
  assert.equal(r.id,locked.id);
  for(const k of ['product','scenario','primary','loose'] as const)assert.equal(r[k],locked.truth[k]);
  assert.deepEqual(r.costs,locked.costs);
  for(const [k,other] of [['full','allTimeline'],['adaptive','adaptive4']] as const){
    const {score,reads,decision}=r[k];
    assert.deepEqual({score,reads,decision},locked.cells[other]);
  }
}
type Flags=ReturnType<typeof flags>;
type Intervals={fullGuard:{correct:readonly number[]};selected:{correct:readonly number[]}};
export function decision(dev:Flags,confirmation:Flags,ci:Intervals){
  return {m4:dev.m4&&confirmation.m4&&ci.fullGuard.correct[0]!>0,
    m5:dev.m5&&confirmation.m5&&ci.selected.correct[0]!>0,
    savings:dev.savings&&confirmation.savings};
}
function summary(batch:Batch,rows:Trial[],cuts:Cuts,receipt:string,development?:Flags){
  const all=totals(rows,cuts),loose=totals(rows,cuts,true);
  const breakdown=(group:(r:Trial)=>string)=>{
    const members=Map.groupBy(rows,group);
    return Object.fromEntries([...members].map(([k,list])=>[k,totals(list,cuts)]));
  };
  const signals=(k:Method)=>{
    const sample=rows.map(r=>decide(r,k,cuts).cell.signals);
    const dual=(x:typeof sample[number])=>x.joint&&x.dualVotes>=6;
    const late=(x:typeof sample[number])=>x.late&&x.stockVotes>=6;
    return {scope:sample.filter(s=>s.tag!=='other').length,ready:sample.filter(s=>s.tag==='ready').length,
      missing:sample.filter(s=>s.orders==='incomplete').length,unread:sample.filter(s=>s.orders==='unread').length,
      joint:sample.filter(dual).length,stock:sample.filter(late).length,both:sample.filter(s=>dual(s)&&late(s)).length};
  };
  const results={revision,batch,receipt,data:sha(rows.map(tick).join('')),cuts,all,loose,
    signals:{full:signals('fullGuard'),existing:signals('existing'),selected:signals('selected'),allOrders:signals('allOrders')},
    scenario:breakdown(r=>r.scenario),
    tier:breakdown(r=>['low','medium','high'][batch==='legacy'?r.stratum:Math.floor(r.stratum/4)]!)};
  if(batch==='legacy')return {...results,criteria:null};
  const slices={...results,criteria:flags(all),
    weekly:breakdown(r=>r.stratum%4>=2?'shift':'stable'),
    basket:breakdown(r=>r.stratum%2?'varies':'fixed')};
  if(batch==='development')return slices;
  assert.ok(development);
  const paired=intervals(rows,cuts);
  return {...slices,paired,decision:decision(development,slices.criteria,paired)};
}


async function loadBatch(batch:Batch,mode:'score'|'check'|'reproduce'){
  const key=batch+'.ndjson';
  const original:Locked[]=batch==='legacy'?JSON.parse(await readFile(legacyFile,'utf8')).rows:[];
  const old=mode==='score'?null:await get(key);
  const lines=old?.split('\n');
  if(lines){assert.equal(lines.pop(),'');assert.equal(lines.length,count(batch))}
  const rows:Trial[]=[];
  for(const {input,identity} of collect(batch)){
    const i=rows.length;
    let row:Trial;
    if(mode==='check'){
      row=JSON.parse(lines![i]!);
    }else{
      const pair:Pair=await runPair(input,{...identity.costs});
      assert.equal(pair.id,identity.id);
      row={...identity,...pair};
      if(i%180===0)console.log(batch,i,'of',count(batch));
    }
    checkRecord(row,identity);
    if(lines)assert.equal(sha(JSON.stringify(row)),sha(lines[i]!),batch+' at '+i);
    if(batch==='legacy')validateLegacy(row,original[i]!);
    rows.push(row);
  }
  assert.equal(rows.length,count(batch));
  return rows;
}
async function execute(cmd:string){
  assert.ok(['--plan','--development','--confirmation','--legacy','--reproduce','--check'].includes(cmd));
  const receipt=await plan(),identity=sha(tick(receipt));
  if(cmd==='--plan'){
    await fresh(path('plan.json'),tick(receipt));console.log(identity);return;
  }
  assertPlan(receipt,await get('plan.json'));
  let cuts:Cuts|undefined,development:Flags|undefined;
  for(const batch of groups){
    const mode=cmd==='--'+batch?'score':cmd==='--reproduce'?'reproduce':'check';
    const rows=await loadBatch(batch,mode);
    if(batch==='development')cuts=calibrate(rows);
    assert.ok(cuts);
    const out=summary(batch,rows,cuts,identity,development);
    if(batch==='development')development=out.criteria!;
    if(mode==='score'){
      assert.equal((await sourceSnapshot()).sourceSha256,receipt.engine);
      for(const [name,digest] of Object.entries(receipt.sources))assert.equal(sha(await readFile(name)),digest);
      await fresh(path(batch+'.ndjson'),rows.map(tick).join(''));
      await fresh(path(batch+'.json'),tick(out));
    }else assert.equal(sha(await get(batch+'.json')),sha(tick(out)),'Score summary mismatch');
    console.log(JSON.stringify({batch,n:rows.length,mode,sha:out.data,summary:sha(tick(out)),
      criteria:out.criteria,decision:'decision' in out?out.decision:null}));
    if(mode==='score')break;
  }
}
if(import.meta.main){
  assert.equal(process.argv.length,3);await execute(process.argv[2]!);
}
