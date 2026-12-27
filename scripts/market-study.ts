import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,writeFile,lstat} from 'node:fs/promises';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {casesFor,config,fingerprints,scenarios,type Split} from './market/generate.ts';
import {baseMethods,choose,points,summary,type Raw} from './market/judge.ts';
import {signs} from './market/robust.ts';
import {runMethods} from './market/methods.ts';

const root=new URL('../',import.meta.url);
const at=(name:string)=>new URL('eval/results/market-'+name+'.json',root);
const digest=(v:unknown)=>hash('sha256',JSON.stringify(v));
const data=(file:URL)=>readFile(file,'utf8').then(value=>JSON.parse(value));
export const saveOnce=(path:string|URL,content:unknown)=>
  writeFile(path,JSON.stringify(content)+'\n',{flag:'wx'});

export async function sourceReceipt(){
  const names=['scripts/market-study.ts','scripts/market/generate.ts','scripts/market/robust.ts',
    'scripts/market/methods.ts','scripts/market/judge.ts','specs/002-operator-reliability/market.md',
    'package-lock.json','test/market-input.test.ts','test/market-protocol.test.ts',
    'test/market-score.test.ts','test/market-stability.test.ts'];
  const files=Object.fromEntries(await Promise.all(names.map(async name=>
    [name,hash('sha256',await readFile(new URL(name,root)))])));
  return {files,runtime:(await sourceSnapshot()).sourceSha256};
}
export function writeSample(split:Split,product:number,scenario:string){
  if(!Object.hasOwn(config,split))throw Error('Unknown split');
  const selected=casesFor(split,product).find(x=>x.truth.scenario===scenario);
  if(!selected)throw Error('Unknown scenario');
  return JSON.stringify(selected.input,null,2);
}
export function validateRows(split:Split,rows:Raw[]){
  assert.equal(rows.length,config[split].products*scenarios.length);
  let i=0;
  for(let p=0;p<config[split].products;p++){
    for(const sample of casesFor(split,p)){
      const r=rows[i++]!;
      assert.equal(r.id,sample.input.diagnosisCase.caseId);
      assert.deepEqual(r.truth,sample.truth);assert.deepEqual(r.costs,sample.costs);
      assert.deepEqual(Object.keys(r.cells),baseMethods);
      for(const key of baseMethods){
        const c=r.cells[key];
        points(r.truth.primary,c,r.costs);
        assert.ok(Number.isFinite(c.score));
        if(key.endsWith('2'))assert.ok(c.reads.length<=4);
        if(key.startsWith('all'))assert.equal(c.reads,'uvospm');
      }
      if(['traffic_decline','conversion_decline'].includes(r.cells.adaptive4.decision)){
        assert.ok(r.stability);
        assert.deepEqual(r.stability,{values:r.stability.values,...signs(r.stability.values)});
      }else assert.equal(r.stability,null);
    }
  }
}
export async function manifest(){
  return {format:'market-v1',source:await sourceReceipt(),development:fingerprints('development'),
    confirmation:fingerprints('confirmation')};
}
async function measure(split:Split){
  const rows:Raw[]=[];
  for(let product=0;product<config[split].products;product++){
    for(const {input,costs,truth} of casesFor(split,product)){
      const prediction=await runMethods(input,costs);
      rows.push({id:input.diagnosisCase.caseId,truth,costs,...prediction});
    }
    if((product+1)%6===0)console.log(split,product+1,'of',config[split].products,'products');
  }
  validateRows(split,rows);
  return rows;
}
type Freeze=Awaited<ReturnType<typeof manifest>>;
function receipt(freeze:Freeze,split:Split,rows:Raw[],pilot?:Raw[]){
  const cut=choose(pilot??rows);
  return {format:'market-trial-v1',split,freeze:digest(freeze),calibration:digest(pilot??rows),
    predictions:digest(rows),summary:summary(rows,cut),rows};
}
async function readTrial(freeze:Freeze,split:Split,pilot?:Raw[]){
  const trial=await data(at(split));
  validateRows(split,trial.rows);
  const expected=receipt(freeze,split,trial.rows,pilot);
  assert.deepEqual(trial,expected);
  return expected;
}
async function checkedManifest(){
  const expected=await manifest();
  assert.deepEqual(await data(at('manifest')),expected,'Market cohort or methods have changed');
  return expected;
}
export async function checkMarket(recompute=false){
  const freeze=await checkedManifest();
  const development=await readTrial(freeze,'development');
  const confirmation=await readTrial(freeze,'confirmation',development.rows);
  if(recompute){
    assert.deepEqual(await measure('development'),development.rows);
    assert.deepEqual(await measure('confirmation'),confirmation.rows);
    assert.deepEqual(freeze.source,await sourceReceipt());
  }
  return {freeze,development,confirmation};
}
async function record(split:Split){
  const file=at(split);
  const prior=await lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error});
  if(prior)throw Error('A first result already exists. Use --reproduce for a read-only verification.');
  const freeze=await checkedManifest();
  const training=split==='confirmation'?await readTrial(freeze,'development'):null;
  const rows=await measure(split);
  const report=receipt(freeze,split,rows,training?.rows);
  assert.deepEqual(await data(at('manifest')),freeze);
  assert.deepEqual(freeze.source,await sourceReceipt());
  if(training)assert.deepEqual(await data(at('development')),training);
  await saveOnce(file,report);
  console.log(split,report.predictions,report.summary.cut,report.summary.criteria);
}

if(import.meta.main){
  const [arg,...params]=process.argv.slice(2);
  if(arg==='--sample'&&params.length===3&&/^\d+$/.test(params[1]!)){
    console.log(writeSample(params[0] as Split,Number(params[1]),params[2]!));
  }else if(params.length)throw Error('Unexpected arguments');
  else if(arg==='--freeze'){
    const before=await manifest();await saveOnce(at('manifest'),before);console.log('Frozen',digest(before));
  }else if(arg==='--develop')await record('development');
  else if(arg==='--confirm')await record('confirmation');
  else if(arg==='--check'||arg==='--reproduce'){
    const {development,confirmation}=await checkMarket(arg==='--reproduce');
    console.log('Verified',development.rows.length,confirmation.rows.length,'rows',confirmation.predictions);
  }else throw Error('Usage: --freeze, --develop, --confirm, --check, --reproduce or --sample split product scenario');
}
