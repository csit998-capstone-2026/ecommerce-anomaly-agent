import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {getEncoding} from 'js-tiktoken';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {sameSnapshot} from '../src/runtime/publication.ts';
import {casesFor} from './market/generate.ts';
import {tape} from './value-prompt/format.ts';
import {model,renderView,type Display} from './value-prompt/presentation.ts';
import {reserve} from './value-prompt/grade.ts';
import {plan,policies} from './source-sequence/choose.ts';
import {limits,rotate,sourceVersions} from './source-sequence/study.ts';

export async function demo(){
  const enc=getEncoding('cl100k_base'),cl=(s:string)=>enc.encode(s,[],[]).length;
  const original=casesFor('confirmation',0).find(d=>d.truth.scenario==='visits')!.input;
  const sources:Record<string,Display>={};
  for(const style of sourceVersions){
    const raw=rotate(original,0,style),input=acceptBusinessInput(raw);
    const report=await diagnoseWithTools(input.diagnosisCase,createSnapshotReadTools(input,versionOf(raw)),
      {synthetic:input.synthetic,provenance:input.provenance,contextTokenCounter:cl});
    assert.ok(report.synthetic&&sameSnapshot(input,report,cl));
    const q=tape(report,0);
    const solve=plan(q,cl);
    sources[style]=model(q,'cl100k_base',reserve,limits.map(limit=>{
      const all=solve(limit,reserve);
      return [limit,Object.fromEntries(policies.map(name=>[name,{selected:all[name],blocked:false}]))];
    }),true);
    assert.deepEqual(sources[style].topics,sources.original!.topics);
  }
  return {sources};
}

if(import.meta.main){
  assert.ok(process.argv.length===3&&['--check','--demo'].includes(process.argv[2]!));
  const name='offline/source-review.html',display=await demo();
  assert.equal(await renderView(display)===await readFile(name,'utf8'),true);
  console.log('五种来源和三种选择方式已核对。');
  if(process.argv[2]==='--demo'){
    const costs=display.sources.alternate!.views[1024]!;
    console.log('打开 '+name+'，选择每天轮换。');
    for(const [i,key] of policies.entries()){
      const card=costs[key]!;
      if('cost' in card)console.log(['原版','允许逐日来源','允许循环来源'][i]+'　'+card.cost+' Token，'+Object.keys(card.link).length+' 条证据');
    }
  }
}
