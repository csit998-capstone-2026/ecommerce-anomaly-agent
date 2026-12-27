import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {createReviewService} from './revision-pairs/service.ts';
import {design,knownDayCase,maskedProducts,type Sample} from './stock-order/cases.ts';
import {auditSample,evaluate,type Row} from './stock-order/trial.ts';
import {saveOnce} from './market-study.ts';

const schema='stock-review-v1',path='eval/results/stock-actions.json';
type Run={rows:Row[];service:Record<string,number>};
export async function sourceMark(){
  const sources=['scripts/stock-study.ts','specs/009-stock-review/spec.md','package-lock.json',
    'scripts/market/generate.ts','scripts/market-study.ts','scripts/revision-pairs/service.ts',
    'scripts/revision-pairs/cases.ts','e2e/stock-trial.test.ts',
    ...['tree.js','branches.js','cases.ts','compare.ts','trial.ts'].map(n=>'scripts/stock-order/'+n),
    ...['tree','branches','cases','order'].map(n=>'test/stock-'+n+'.test.ts')];
  return {runtime:(await sourceSnapshot()).sourceSha256,
    sources:Object.fromEntries(await Promise.all(sources.map(async k=>[k,hash('sha256',await readFile(k))])))};
}
export function* samples(){
  for(let i=0;i<design.known;i++)yield knownDayCase(i);
  for(let i=0;i<design.products;i++)yield* maskedProducts(i);
}
export function auditRun(run:Run,items:Iterable<Sample>=samples()){
  const unique=new Set<string>();
  let n=0,reads=0,revisions=0;
  for(const s of items){
    const row=run.rows[n++]!;
    assert.ok(row&&!unique.has(row.input));unique.add(row.input);
    auditSample(s,row);
    reads+=row.seen.length;
    if(row.trial){
      revisions++;reads+=row.trial.readback.length;
      assert.ok(!unique.has(row.trial.revision));unique.add(row.trial.revision);
    }
  }
  assert.equal(run.rows.length,n);
  assert.deepEqual(run.service,{completed:n+revisions,revisions,reads,repairs:0,preconditionFailed:revisions,
    replayed:2*revisions,conflicts:revisions,receipts:revisions});
}
async function conduct(){
  const api=await createReviewService();
  const rows:Row[]=[];
  try{
    for(const sample of samples()){
      try{rows.push(await evaluate(api,sample))}
      catch(e){throw Error('Sample '+sample.arm+' '+sample.index,{cause:e})}
      if(rows.length%12===0)console.log('checked',rows.length);
    }
    return {rows,service:await api.check()};
  }finally{await api.close()}
}
export async function loadTrials():Promise<Run>{
  const {recorded}=await import('./stock-order/receipt.ts');
  const raw=await readFile(path,'utf8');
  assert.equal(hash('sha256',raw),recorded);
  const saved=JSON.parse(raw);
  assert.equal(saved.schema,schema);
  assert.deepEqual(saved.design,design);
  assert.deepEqual(saved.source,await sourceMark());
  auditRun(saved);
  return {rows:saved.rows,service:saved.service};
}
if(import.meta.main){
  const mode=process.argv[2];assert.ok(process.argv.length===3&&['--record','--check','--reproduce'].includes(mode!));
  if(mode==='--check'){
    const {service}=await loadTrials();console.log(mode,service);
  }else{
    const source=await sourceMark();
    const expected=mode==='--record'?null:hash('sha256',await readFile(path));
    const result={schema,design,source,...await conduct()};
    auditRun(result);assert.deepEqual(source,await sourceMark());
    const fingerprint=hash('sha256',JSON.stringify(result)+'\n');
    if(!expected)await saveOnce(path,result);
    else assert.equal(fingerprint,expected);
    console.log(mode,fingerprint,result.service);
  }
}
