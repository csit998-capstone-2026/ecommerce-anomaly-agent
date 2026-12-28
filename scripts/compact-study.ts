import {hash} from 'node:crypto';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {reportChunks} from '../src/algorithms/report-budget.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {publicInput} from '../src/experiments/public-replay.ts';
import {selection} from './workbench-study.ts';
import {saveOnce} from './market-study.ts';
import {casesFor} from './market/generate.ts';
import {runDiagnosis} from './standalone/engine.js';
import {compileTable} from './compact-count/table.ts';
import {byteCost} from './compact-count/counter.js';
import {variants,methods,calibrate,chargeFor,optionsFor,scopeFor,type Variant} from './compact-count/score.ts';
import {assess,panel,assessGate,productIntervals,checkPanel} from './compact-count/panel.ts';
import type {BusinessDataset} from '../src/data/json-tools.ts';

const digest=(x:unknown)=>hash('sha256',JSON.stringify(x));
const resultFile='eval/results/compact-count.json';
const design={development:234,market:1248,historical:288,public:60};
const widths={market:13,historical:12,public:1};
type Group=Awaited<ReturnType<typeof selection>>[number];
type Datum=ReturnType<typeof assess>;
type Family=Group['family'];
export async function sourceState(){
  const paths=['specs/008-local-agent/compact-count.md','package-lock.json',
    'scripts/compact-study.ts','scripts/workbench-study.ts','scripts/standalone/engine.js',
    'scripts/market/generate.ts','scripts/confirmation.ts','eval/results/local-parity.json','data/uci-replay/daily.csv',
    ...['counter.js','table.ts','score.ts','panel.ts'].map(k=>'scripts/compact-count/'+k),
    ...['count','score','panel','study'].map(k=>'test/compact-'+k+'.test.ts')];
  const sources=Object.fromEntries(await Promise.all(paths.map(async p=>[p,hash('sha256',await readFile(p))])));
  return {runtime:(await sourceSnapshot()).sourceSha256,table:digest(await compileTable()),sources};
}
async function develop(dev:BusinessDataset[],count:Awaited<ReturnType<typeof localTokenizer>>){
  const texts:string[]=[],versions=new Set<string>();
  for(const input of dev){
    const v=versionOf(input);
    assert.ok(!versions.has(v));versions.add(v);
    const r=await runDiagnosis({input,inputVersion:v},v);
    for(const e of reportChunks(r.evidence))texts.push(e.summaryText,e.fullText);
  }
  assert.ok(versions.size&&texts.length);
  const model=calibrate(texts,count);
  return {versions,calibration:{reports:dev.length,texts:texts.length,chain:digest([[...versions],texts]),model}};
}

export async function compute(dev:BusinessDataset[],samples:Group[],notify?:(group:string,n:number)=>void){
  const table=await compileTable(),count=await localTokenizer(),tableBytes=byteCost(JSON.stringify(table));
  const {versions:seen,calibration}=await develop(dev,count);
  const options=optionsFor(table,calibration.model,count);
  const groups=[],list:string[]=[],all={original:[],short:[],long:[],mixed:[]} as Record<Variant,Datum[]>;
  const strata:Datum[][][]=[];
  for(const {family,items} of samples){
    const products=new Map<string,Datum[]>(),part:Datum[]=[];
    let reads=0,screened=0;
    assert.ok(items.length&&items.length%widths[family]===0);
    const inputs=await Promise.all(items.map(v=>typeof v==='string'?publicInput(v):v));
    for(const item of inputs){
      assert.ok(item);
      const input=item as BusinessDataset,v=versionOf(input);
      assert.ok(!seen.has(v));seen.add(v);list.push(v);
      const r=await runDiagnosis({input,inputVersion:v},v);
      assert.equal(r.inputVersion,v);
      assert.equal(r.tokenAccounting,'heuristic');
      const key=JSON.stringify([r.diagnosisCase.storeId,r.diagnosisCase.skuId]);
      const before=digest(r);
      for(const mode of variants){
        const result=assess(r,mode,options);
        all[mode].push(result);
        if(mode==='original'){
          const siblings=products.get(key)??[];
          siblings.push(result);
          products.set(key,siblings);part.push(result);
        }
      }
      assert.equal(digest(r),before);
      assert.equal(versionOf(input),v);
      reads+=r.queriedMetrics.length;screened+=Number(!!r.verification.screening);
      if(part.length%96===0||part.length===items.length)notify?.(family,part.length);
    }
    assert.ok([...products.values()].every(p=>p.length===widths[family]));
    strata.push([...products.values()]);
    groups.push({family,products:products.size,reads,screened,base:panel(part)});
  }
  const overall=Object.fromEntries(variants.map(k=>[k,panel(all[k])])) as Record<Variant,ReturnType<typeof panel>>;
  const intervals=productIntervals(strata);
  const content={calibration,groups,tableBytes,overall,intervals,gate:assessGate(tableBytes,overall),versions:digest(list)};
  return {...content,seal:digest(content)};
}

export function inspect(value:Awaited<ReturnType<typeof compute>>,spec:Record<string,number>=design){
  const {seal,...content}=value;
  assert.equal(digest(content),seal);
  const {groups,gate,tableBytes,overall,intervals,calibration}=content;
  assert.deepEqual(['development',...groups.map(g=>g.family)],Object.keys(spec));
  assert.equal(spec.development,calibration.reports);
  assert.equal(calibration.texts,calibration.model.reduce((s,m)=>s+m.seen,0));
  chargeFor(calibration.model);
  assert.match(content.versions,/^[0-9a-f]{64}$/);
  for(const g of groups){
    const n=spec[g.family];assert.equal(g.base.reports,n);
    assert.equal(g.products*widths[g.family as Family],n);
    assert.ok(g.screened>=0&&g.screened<=n!&&g.reads>=n!);
    checkPanel(g.base,'original');
  }
  assert.deepEqual(intervals.strata,groups.map(v=>v.products));
  assert.equal(intervals.draws,4096);
  for(const mode of variants){
    checkPanel(overall[mode],mode);
    for(const k of ['texts','reports','present','dual'] as const)
      assert.equal(overall[mode][k],groups.reduce((s,row)=>s+row.base[k],0));
  }
  for(const k of methods){
    assert.equal(overall.original.under[k],groups.reduce((s,g)=>s+g.base.under[k],0));
    for(const [i,row] of overall.original.budgets.entries()){
      const x=row.cells[k];
      for(const field of Object.keys(x) as (keyof typeof x)[])
        assert.equal(x[field],groups.reduce((s,g)=>s+g.base.budgets[i]!.cells[k][field],0));
    }
  }
  assert.deepEqual(gate,assessGate(tableBytes,overall));
}

async function verifyOriginal(data:Awaited<ReturnType<typeof compute>>){
  const {groups}=JSON.parse(await readFile('eval/results/local-parity.json','utf8'));
  for(const [i,row] of data.groups.entries()){
    const prior=groups[i];
    assert.deepEqual([row.family,row.reads,row.screened,row.base.texts],
      [prior.family,prior.totals.reads,prior.totals.screened,prior.totals.references*2]);
  }
  assert.equal(data.tableBytes,byteCost(JSON.stringify(await compileTable())));
}
if(import.meta.main){
  const cmd=process.argv[2];assert.ok(process.argv.length===3&&['--record','--check','--reproduce'].includes(cmd!));
  const source=await sourceState(),schema='compact-count-v1';
  const previous=cmd==='--record'?null:await readFile(resultFile,'utf8');
  let report;
  if(cmd==='--check'){
    report=JSON.parse(previous!);
    const {compactDigest}=await import('./compact-count/record.ts');
    assert.equal(hash('sha256',previous!),compactDigest);
  }else{
    const dev=Array.from({length:18},(_,k)=>casesFor('development',k).map(x=>x.input)).flat();
    const sample=await selection();
    const data=await compute(dev,sample,(k,n)=>console.log(k,n));
    report={schema,source,data};
    assert.deepEqual(source,await sourceState());
  }
  assert.deepEqual(report.source,source);assert.equal(report.schema,schema);
  inspect(report.data);await verifyOriginal(report.data);
  if(!previous)await saveOnce(resultFile,report);
  else assert.equal(hash('sha256',previous),hash('sha256',JSON.stringify(report)+'\n'));
  console.log(cmd,hash('sha256',await readFile(resultFile)));
  console.log(JSON.stringify(report.data.gate));
}
