import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {Script} from 'node:vm';
import assert from 'node:assert/strict';
import {walkWorker} from './decision-replay/bundle.ts';
import {packExample} from './standalone/samples.ts';
import {engineBundle} from './standalone/build.ts';
import {safeWorkerSource,updateBundle} from './local-update/build.ts';
import {compileTable} from './compact-count/table.ts';
import {inspectInput} from './standalone/engine.js';
import {stockWorker} from './stock-order/worker.ts';
import {checkedLesson} from './local-update/lesson.ts';
import {dailyProjection} from '../src/runtime/measurements.ts';

const file=(n:string)=>readFile(n,'utf8');
const source=(name:string)=>file('scripts/standalone/'+name);
const encode=(v:unknown)=>JSON.stringify(v).replaceAll('<','\\u003c');

export async function materials(){
  const samples:Record<string,string>={};
  for(const n of ['02','04']){
    const text=await file('data/mock-v1/files/examples/sample-'+n+'.json');
    const {input}=await inspectInput(text);
    assert.equal(input.synthetic,true);
    samples[n]=JSON.stringify(input);
  }
  const d=JSON.parse(samples['02']!);
  const days=dailyProjection(d.observations).series;
  assert.equal(days[7]?.date,'2025-05-28');assert.equal(days[7]?.units_sold,59);assert.equal(days[7]?.stock_on_hand,96);
  assert.equal(days[11]?.date,'2025-06-01');assert.equal(days[11]?.stock_on_hand,0);
  return {samples,plot:days.map(r=>[r.date,r.units_sold])};
}
export async function workerSource(){
  const {source:bundle}=await engineBundle('scripts/standalone/session.js');
  const script="'use strict';\nconst agent="+bundle+';\n'+await source('worker.js');
  new Script(script,{filename:'local-agent-worker.js'});
  return script;
}
async function meterTools(base:string,core:string){
  const strategy=(await engineBundle('src/algorithms/report-budget.ts')).source;
  const code=(await Promise.all(['counter','preview'].map(f=>file('scripts/compact-count/'+f+'.js'))))
    .join('\n').replace(/^export (?=(?:async )?function )/gm,'');
  const lines=base.split('\n');
  assert.equal(lines.shift(),'const work=agent.createSession(progress=>self.postMessage({progress}));');
  const src=code+'\nconst budget={...agent,...'+strategy+',counters,table:'+encode(await compileTable())+
    '};\nconst work={perform:m=>inspectCosts(budget,m)};\n'+lines.join('\n');
  safeWorkerSource(core+src);
  return src;
}
async function updateTools(script:string){
  const base=await source('worker.js');
  assert.ok(script.endsWith(base)&&base.split('agent.createSession(').length===2);
  const boundary=script.length-base.length;
  const update=await file('scripts/local-update/session.js');
  const api=update.replace(/^export function (changeFromForm|createUpdate)\(/gm,'function $1(');
  const common='const revisionAPI='+await updateBundle()+';\n';
  const extension=common+api+'\n'+
    base.replace('agent.createSession(','createUpdate(revisionAPI,agent,');
  safeWorkerSource(script.slice(0,boundary)+extension);
  const read=(await engineBundle('src/runtime/input-format.ts')).source;
  const checks=(await file('scripts/local-update/pair.js')).replace('export function createPair(','function createPair(');
  const pair=checks+'\nconst work=createPair({...revisionAPI,...'+read+'},agent);\n'+base.slice(base.indexOf('\n')+1);
  safeWorkerSource(script.slice(0,boundary)+common+pair);
  const csv=(await engineBundle('web/daily-csv.js')).source;
  const scan=(await file('scripts/local-update/daily.js')).replace(/^export (?=(?:async )?function )/gm,'');
  const daily=scan+'\nconst csvApi={...revisionAPI,...'+csv+',...'+read+'};\n'+
    'const work={perform:m=>matchSheet(csvApi,agent,m)};\n'+base.slice(base.indexOf('\n')+1);
  safeWorkerSource(script.slice(0,boundary)+common+daily);
  const raw=await file('data/rehearsal/gap.json');
  const {input,inputVersion}=await inspectInput(raw);
  assert.equal(input.synthetic,true);
  assert.equal(inputVersion,'cd850bf71db9c5f9f483bd81948cc398ac963da46f0918f6f30e2540c5cf1e00');
  const scope=await stockWorker(script.slice(0,boundary),common,base);
  return {extension,boundary,common:common.length,pair,daily,scope,walk:await walkWorker(script.slice(0,boundary),base),stock:await checkedLesson(),
    gap:JSON.stringify(input),meter:await meterTools(base,script.slice(0,boundary))};
}
export async function buildPage(){
  const walk=(path:string)=>file('scripts/decision-replay/'+path);
  const panel=await walk('panel.html');
  const body=(await source('page.html')).replace('%%WALK%%',()=>panel);
  const css=await source('page.css')+'\n'+await walk('display.css');
  const tree=(await file('scripts/stock-order/tree.js')).replace('export function stockTree(','function stockTree(');
  const samplesReader=(await source('example.js')).replace('export function readExample','function readExample');
  const controller=await walk('display.js')+'\n'+await walk('local.js')+'\n'+samplesReader+'\n'+tree+'\n'+(await Promise.all(['chart','result','followup','meter','pair','daily','stock','page'].map(k=>source(k+'.js')))).join('\n');
  const worker=await workerSource();
  const {plot,samples}=await materials(),review=await updateTools(worker);
  const options={plot,samples:Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,packExample(v)])),
    review:{...review,gap:packExample(review.gap),stock:{...review.stock,input:packExample(JSON.stringify(review.stock.input))}}};
  const script="'use strict';\n"+controller+'\nlaunchLocal('+encode(options)+','+encode(worker)+');';
  new Script(script,{filename:'local-page.js'});
  assert.doesNotMatch(css,/<\/style|@import|url\s*\(/i);
  assert.doesNotMatch(script,/<\/script|\.innerHTML|\.outerHTML|\.insertAdjacentHTML|\beval\s*\(|\bfetch\s*\(|\bimport\s*\(|localStorage|indexedDB|sessionStorage|document\.write/i);
  const seal=(text:string)=>hash('sha256',text,'base64');
  return body.replace('%%CSS%%',()=>css).replace('%%JS%%',()=>script)
    .replace('%%CSS_HASH%%',seal(css)).replace('%%JS_HASH%%',seal(script));
}
if(import.meta.main){
  const cmd=process.argv[2];assert.ok(process.argv.length===3&&['--build','--check'].includes(cmd!));
  const path='offline/diagnose.html',page=await buildPage();
  if(cmd==='--build')await writeFile(path,page);
  assert.equal(hash('sha256',await file(path)),hash('sha256',page));
  console.log(path,Buffer.byteLength(page),hash('sha256',page));
}
