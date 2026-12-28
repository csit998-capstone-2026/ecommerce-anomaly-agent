import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {calculate,comparisons,type Goal} from './retail/grade.ts';
import {groups} from './retail/plan.ts';
import {states,timeline} from './retail/case.ts';
import {stamp,readProof,matchEarlier,uciCoverage,type Review} from './retail-study.ts';
import {isolated,runStage} from './verify-clean.ts';

const pins={
  development:'d1ded727e152949abf872c0012fde883c97c93836ab6f59dfea25497d78202da',
  confirmation:'7617117872fab92bae9efe6c5cfb181f61c82b23fa9fccc2a15b7364333d0c6b'
};
const file=(name:string)=>readFile(name,'utf8');
export async function published():Promise<Record<string,string>>{
  return {development:await file('eval/results/retail-calibration.json'),confirmation:await file('eval/results/retail-confirmation.json')};
}
export async function verifyFiles(raw:Record<string,string>){
  assert.deepEqual(Object.keys(raw).sort(),['confirmation','development']);
  const id=await stamp();
  const development=readProof(raw.development!,pins.development,id,null);
  await matchEarlier(development);
  const confirmation=readProof(raw.confirmation!,pins.confirmation,id,{digest:pins.development,parameter:development.parameter});
  assert.deepEqual(development.parameter,{weight:50,threshold:90});
  return {development,confirmation,coverage:await uciCoverage()};
}
export async function material(){return verifyFiles(await published())}
export function stats(v:(number|null)[]){
  const x=v.filter((f):f is number=>f!==null);
  return {low:x.length?Math.min(...x):null,high:x.length?Math.max(...x):null,valid:x.length};
}
export function presentation(r:Review,group:typeof groups[number],goal:Goal){
  const {phase,http,totals:t}=r;
  const {overall}=t[group],{population:p,methods,statuses,pairs}=overall;
  const panel=t[group][goal];
  const metrics=Object.fromEntries(comparisons.map(k=>{
    const v=methods[k];
    return [k,{selected:v.n,correct:v[goal],...calculate(v,p,goal)}];
  }));
  const chips=(rows:typeof panel.slot,slot:boolean)=>rows.map(x=>({
    title:slot?timeline(x.index)[0]+' 至 '+timeline(x.index)[55]:'门店 '+String(x.index+1).padStart(2,'0'),
    delta:x.change.both,without:x.excluded.both
  }));
  const slots=chips(panel.slot,true),shops=chips(panel.store,false);
  const stages=states.map(k=>({id:k,n:statuses[k].n,hit:statuses[k][goal]}));
  const primary=phase==='confirmation'&&group==='main'&&goal==='both';
  return {phase,group,goal,population:p,http,metrics,stages,
    scope:{all:t.checked,zero:t.zero,ordinary:t.ordinary,main:t.main.overall.population.n,sparse:t.sparse.overall.population.n},
    from:timeline(r.blocks[0]!.slot)[0],through:timeline(r.blocks.at(-1)!.slot)[55],
    gate:primary?t.decision:null,base:panel.base,weakest:panel.weakest,pooled:panel.pooled,
    slots,shops,ranges:{slot:stats(slots.map(x=>x.without)),shop:stats(shops.map(x=>x.without))},
    matches:{groups:pairs.groups,steady:pairs.steady,other:pairs.other,weight:pairs.weight,
      change:pairs.weight?pairs[goal]/pairs.weight:null}};
}
export async function generate(source:Awaited<ReturnType<typeof material>>){
  const views=[];
  for(const row of [source.confirmation,source.development])for(const k of groups)
    for(const target of ['both','total'] as const)views.push(presentation(row,k,target));
  const read=(name:string)=>file('scripts/retail-view/'+name);
  const data=JSON.stringify({views,coverage:source.coverage,pins}).replaceAll('<','\\u003c');
  const js=await read('reader.js')+'\nshowEvidence('+data+');',css=await read('style.css');
  assert.doesNotMatch(js,/<\/script|\.innerHTML|\beval\s*\(|\bfetch\s*\(|localStorage|sessionStorage|\bimport\s*\(/i);
  assert.doesNotMatch(css,/url\s*\(|@import|<\/style/i);
  const sri=(s:string)=>hash('sha256',s,'base64');
  return (await read('reader.html')).replace('%%CSS%%',()=>css).replace('%%JS%%',()=>js)
    .replace('%%CSS_HASH%%',sri(css)).replace('%%JS_HASH%%',sri(js));
}
if(import.meta.main){
  const [mode,path,...extra]=process.argv.slice(2);
  assert.ok(mode&&['--build','--check','--reproduce'].includes(mode)&&extra.length===0);
  assert.equal(mode==='--reproduce',!!path);
  const data=await material();
  const out='offline/sales-evidence.html',html=await generate(data);
  if(mode==='--build')await writeFile(out,html);
  assert.equal(hash('sha256',await file(out)),hash('sha256',html));
  if(mode==='--reproduce'){
    const zip=resolve(path!);
    await isolated(fileURLToPath(new URL('../',import.meta.url)),async dir=>{
      await runStage(dir,'Earlier periods and independent audit',['scripts/retail-study.ts','--confirm-dev',zip]);
      await runStage(dir,'Later periods and independent audit',['scripts/retail-study.ts','--confirm-final',zip,pins.development]);
    });
  }
  console.log(out,hash('sha256',html),Buffer.byteLength(html));
  console.log('Checked',data.development.totals.checked,'and',data.confirmation.totals.checked,
    'store/item periods. Predeclared tests',data.confirmation.totals.decision);
}
