import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import type {BusinessDataset} from '../src/data/json-tools.ts';
import {digestOf} from '../src/runtime/requests.ts';
import {saveOnce} from './market-study.ts';
import {selection} from './workbench-study.ts';
import {casesFor} from './market/generate.ts';
import {pairedFile,workers} from './revision-pairs/browser.ts';
import {createReviewService} from './revision-pairs/service.ts';
import {makeChange,maskedCase,restored,twin,compareReads,type Mask} from './revision-pairs/cases.ts';
import {content,verifyUpdate} from './revision-pairs/compare.ts';
import {design,summary,total,validate,type Row,type Group} from './revision-pairs/summary.ts';
export {design,validate};

const path='eval/results/revision-pairs.json',schema='revision-pairs-v1';
type Case={input:BusinessDataset|string;mask?:Mask};
type Series={family:string;items:Case[]};
export async function stamp(){
  const files=['scripts/revision-study.ts','scripts/local-update/session.js','scripts/local-update/build.ts',
    'scripts/workbench-study.ts','scripts/standalone/build.ts','scripts/market/generate.ts',
    'scripts/confirmation.ts','specs/008-local-agent/revision-parity.md','data/uci-replay/daily.csv',
    'package-lock.json','test/revision-cases.test.ts','e2e/revision-pairs.test.ts','e2e/revision-study.test.ts',
    ...['browser','cases','compare','service','summary'].map(k=>'scripts/revision-pairs/'+k+'.ts')];
  const {base,revision}=await workers();
  return {runtime:(await sourceSnapshot()).sourceSha256,base:hash('sha256',base),revision:hash('sha256',revision),
    files:Object.fromEntries(await Promise.all(files.map(async k=>[k,hash('sha256',await readFile(k))])))};
}
async function series(){
  const groups:Series[]=(await selection()).map(({family,items})=>({family,items:items.map(input=>({input}))}));
  assert.equal(groups[0]!.family,'market');
  const stress:Case[]=[];
  for(let i=0;i<96;i++){
    const sample=casesFor('confirmation',i);
    for(const [n,x] of sample.entries()){
      const parent=groups[0]!.items[i*13+n]!;
      assert.deepEqual(parent.input,x.input);
      parent.mask=twin(sample,x.input);
    }
    stress.push(maskedCase(sample,i));
  }
  groups.push({family:'stress',items:stress});
  return groups;
}

export async function runStudy(samples:Series[],notify?:(family:string,n:number)=>void){
  const api=await createReviewService();
  const groups:Group[]=[];
  try{
    await pairedFile(async open=>{
      for(const {family,items} of samples){
        const rows:Row[]=[];
        for(const [n,sample] of items.entries()){
          try{
            const mask=sample.mask;
            let input=typeof sample.input==='string'?await api.dataset(sample.input):sample.input;
            let parent=await api.diagnose(input);
            const {supplementPlan:plan,report}=parent;
            compareReads(input,report,plan);
            const evidence:unknown[]=[content(report),plan];
            const steps:Row['steps']=[];
            let end=false,control=null;
            if(!mask||!plan.total){
              const out=await open(input,report);
              assert.deepEqual(out,{plan,progress:[]});
            }else{
              assert.ok(!restored(input,mask));
              for(const round of [1,2]){
                const patch=makeChange(input,mask,parent.supplementPlan,round);
                const [web,local]=await Promise.all([api.amend(parent,patch),open(input,parent.report,patch)]);
                const pair=verifyUpdate({parent,input,patch,web,local});
                parent=pair.child;
                steps.push({...summary(parent.report),count:patch.entries.length,
                  zero:patch.entries.filter(e=>e.value===0).length,
                  replaced:input.observations.length+patch.entries.length-pair.input.observations.length,
                  left:parent.supplementPlan.total,kept:local.view.evidence.length});
                evidence.push(pair.fingerprint);input=pair.input;
                end=restored(input,mask);
                if(end||!parent.supplementPlan.total)break;
              }
              if(end){
                const full=await api.diagnose(mask.original);
                compareReads(mask.original,full.report,full.supplementPlan);
                control=summary(full.report);evidence.push(content(full.report));
              }
            }
            rows.push({...summary(report),version:report.inputVersion,proof:digestOf(evidence),
              slots:plan.total,conflict:plan.conflictCount,
              mask:mask?{metric:mask.rows[0]!.metric,reason:mask.reason,days:mask.rows.length}:null,
              steps,end,control});
            if((n+1)%50===0||n+1===items.length)notify?.(family,n+1);
          }catch(e){throw Error('Revision group '+family+' item '+(n+1),{cause:e})}
        }
        groups.push({family,rows,totals:total(rows)});
      }
    });
    const service=await api.check();
    const result={groups,totals:total(groups.flatMap(g=>g.rows)),service,digest:digestOf(groups)};
    validate(result,Object.fromEntries(samples.map(x=>[x.family,x.items.length])));
    return result;
  }finally{await api.close()}
}

if(import.meta.main){
  const mode=process.argv[2];assert.ok(process.argv.length===3&&['--record','--check','--reproduce'].includes(mode!));
  const source=await stamp();
  const original=mode==='--record'?null:await readFile(path,'utf8');
  let result;
  if(original!==null){
    result=JSON.parse(original);assert.equal(result.schema,schema);assert.deepEqual(result.source,source);
    validate(result);
    if(mode==='--check'){
      const {recorded}=await import('./revision-pairs/receipt.ts');
      assert.equal(hash('sha256',original),recorded);
    }
  }
  if(mode!=='--check'){
    result={schema,source,...await runStudy(await series(),(name,n)=>console.log(name,n))};
    validate(result);assert.deepEqual(await stamp(),source);
    if(original===null)await saveOnce(path,result);
    else assert.equal(hash('sha256',JSON.stringify(result)+'\n'),hash('sha256',original));
  }
  console.log(mode,hash('sha256',await readFile(path)),result.service,result.totals);
}
