import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {dataset,loadAggregates} from '../eval/uci-replay.ts';
import type {BusinessDataset} from '../src/data/json-tools.ts';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {casesFor} from './market/generate.ts';
import {confirmationData} from './confirmation.ts';
import {challenge} from './operator-corpus.ts';
import {saveOnce} from './market-study.ts';
import {compare,groupResults,type Pair} from './immutable/measure.ts';

const root=new URL('../',import.meta.url);
const target=new URL('eval/results/fixed-recheck.json',root);
const digest=(x:unknown)=>hash('sha256',JSON.stringify(x));
const batches=['market','historical','stress','public'] as const;
type Family=typeof batches[number];
type File={data:BusinessDataset;id:string;version:string;group:string};
type Row=Omit<File,'data'>&{pair:Pair};
type Sample={limit:number;rows:Row[]};
const limits=[4,2];

export function groupEntry(family:Family,input:BusinessDataset):File{
  const data=acceptBusinessInput(input);
  const scope=data.diagnosisCase;
  const group=family+'-'+digest([scope.storeId,scope.skuId]).slice(0,16);
  return {data,id:scope.caseId,version:versionOf(data),group};
}
export function recordOf({id,version,group}:Omit<File,'data'>){return {id,version,group}}

export async function inputs(){
  const {daily,manifest}=await loadAggregates();
  const raw={
    market:Array.from({length:96},(_,i)=>casesFor('confirmation',i).map(c=>c.input)).flat(),
    historical:confirmationData().inputs,
    stress:Array.from(challenge('confirmation'),p=>p.input),
    public:Array.from(daily,([sku,rows])=>dataset(sku,rows,manifest)),
  };
  const result=batches.map(id=>({id,files:raw[id].map(input=>groupEntry(id,input))}));
  assert.deepEqual(result.map(b=>b.files.length),[1248,288,960,60]);
  assert.deepEqual(result.map(b=>new Set(b.files.map(f=>f.group)).size),[96,24,48,60]);
  assert.equal(new Set(result.flatMap(b=>b.files.map(f=>f.version))).size,2556);
  return result;
}
export function finalDecision(evidence:Sample[]){
  assert.deepEqual(evidence.map(e=>e.limit),limits);
  const files=evidence[0]!.rows.map(recordOf);
  assert.equal(new Set(files.map(f=>f.version)).size,files.length);
  const stats=evidence.map(({limit,rows})=>{
    assert.deepEqual(rows.map(recordOf),files);
    return groupResults(rows,limit).methods;
  });
  const equivalent=stats.every(result=>result.project.different===0&&result.project.changed===0&&
    result.project.lostMetric===0&&result.project.saved>=0);
  const saves=stats[0]!.project.saved>0;
  const pass=equivalent&&saves;
  const comparable=(['first','last'] as const).filter(name=>stats.every(r=>!r[name].different&&!r[name].changed&&!r[name].lostMetric));
  const betterThanSimple=pass&&comparable.every(name=>stats[0]!.project.saved>stats[0]![name].saved);
  return {equivalent,saves,pass,comparable,betterThanSimple};
}

const files=['scripts/immutable/project.ts','scripts/immutable/controller.ts','scripts/immutable/measure.ts',
  'scripts/fixed-study.ts','scripts/market/generate.ts','scripts/confirmation.ts','scripts/operator-corpus.ts',
  'specs/002-operator-reliability/immutable-tail.md','test/immutable-tail.test.ts','test/fixed-study.test.ts',
  'test/fixed-register.test.ts','e2e/fixed-rechecks.test.ts','data/uci-replay/daily.csv','package-lock.json'];
async function sources(){
  return {runtime:(await sourceSnapshot()).sourceSha256,files:Object.fromEntries(
    await Promise.all(files.map(async name=>[name,hash('sha256',await readFile(new URL(name,root)))])))};
}

async function compose(saved?:{id:Family;trials:Sample[]}[]){
  const source=await sources();
  const family=await inputs();
  if(saved)assert.deepEqual(saved.map(x=>x.id),batches);
  const groups=[];
  for(const [n,{id,files}] of family.entries()){
    const trials:Sample[]=[];
    for(const [i,limit] of limits.entries()){
      const rows:Row[]=[];
      if(saved){
        const trial=saved[n]!.trials[i]!;
        assert.equal(trial.limit,limit);
        assert.deepEqual(trial.rows.map(recordOf),files.map(recordOf));
        rows.push(...trial.rows);
      }else{
        for(const f of files){
          rows.push({...recordOf(f),pair:await compare(f.data,limit)});
          if(rows.length%100===0||rows.length===files.length)console.log(id,limit,rows.length,files.length);
        }
      }
      trials.push({limit,rows});
    }
    const summary=trials.map(({limit,rows})=>({limit,...groupResults(rows,limit)}));
    groups.push({id,trials,summary});
  }
  const all=limits.map((limit,i)=>({limit,rows:groups.flatMap(g=>g.trials[i]!.rows)}));
  const overall=all.map(({limit,rows})=>({limit,...groupResults(rows,limit)}));
  const decision=finalDecision(all);
  assert.deepEqual(await sources(),source);
  return {format:'immutable-1',source,groups,overall,decision};
}

if(import.meta.main){
  const mode=process.argv[2];
  assert.ok(process.argv.length===3&&['--record','--check','--reproduce'].includes(mode!));
  const bytes=mode==='--record'?undefined:await readFile(target);
  const result=await compose(mode==='--check'?JSON.parse(bytes!.toString()).groups:undefined);
  const key=hash('sha256',JSON.stringify(result)+'\n');
  if(!bytes)await saveOnce(target,result);
  else assert.equal(key,hash('sha256',bytes));
  console.log(mode,key,result.decision);
  console.table(result.overall[0]!.methods);
}
