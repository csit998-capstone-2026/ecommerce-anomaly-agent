import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {Script} from 'node:vm';
import assert from 'node:assert/strict';
import {engineBundle} from './standalone/build.ts';
import {inspectInput} from './standalone/engine.js';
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
export async function buildPage(){
  const body=await source('page.html');
  const css=await source('page.css');
  const controller=(await Promise.all(['chart','result','page'].map(k=>source(k+'.js')))).join('\n');
  const script="'use strict';\n"+controller+'\nlaunchLocal('+encode(await materials())+','+encode(await workerSource())+');';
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
