import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {applicationHash} from '../browser-rehearsal.ts';
import type {BusinessDataset} from '../../src/data/json-tools.ts';

export type Mode='official'|'short'|'rotation';
export function windowPlan(mode:Mode){
  assert.ok(mode==='official'||mode==='short'||mode==='rotation');
  const common={capacity:20,windowCount:3,formats:6};
  return mode==='official'?
    {...common,mode,rounds:72,interval:720000,recheck:540000,recover:660000,ttl:600000,tolerance:15000,initialLimit:90000}:
    {...common,mode,rounds:mode==='rotation'?18:1,interval:16000,recheck:5500,recover:13200,ttl:11000,tolerance:3500,initialLimit:5200};
}
export type Plan=ReturnType<typeof windowPlan>;
const files=Array.from({length:6},(_,i)=>'data/mock-v1/files/examples/sample-0'+(i+1)+'.json');
const at=(path:string)=>new URL('../../'+path,import.meta.url);
export const digest=(data:string|Buffer)=>hash('sha256',data);
export const stamp=(v:unknown)=>digest(JSON.stringify(v));
export function rotate(n:number){
  assert.ok(Number.isInteger(n)&&n>=0);
  const sizes=[320,768,1360],turn=Math.floor(n/6)%3;
  return {first:n%6,kept:(n+3)%6,widths:sizes.map((_,i)=>sizes[(turn+i)%3]!)};
}
export async function sourceSet():Promise<BusinessDataset[]>{
  const data=await Promise.all(files.map(async f=>JSON.parse(await readFile(at(f),'utf8'))));
  assert.ok(data.every(d=>d.synthetic===true&&d.provenance==='synthetic-mock-commerce-v1'));
  return data;
}
export function sampleFor(bank:BusinessDataset[],round:number,index:number){
  const {first,kept}=rotate(round);
  assert.ok(Number.isInteger(index)&&index>=0&&index<=20);
  const input=structuredClone(bank[index===0?first:index===1?kept:(round+index)%6]!);
  const id='window-'+round+'-'+index;
  input.diagnosisCase.caseId=id;
  for(const row of input.observations)row.caseId=id;
  return input;
}
export async function identify(){
  const touched=['specs/002-operator-reliability/receipt-windows.md','test/receipt-windows.test.ts',
    'e2e/receipt-windows.test.ts','scripts/receipt-windows.ts',
    ...['plan','review','live'].map(f=>'scripts/residence/'+f+'.ts'),...files];
  const sources=await Promise.all(touched.map(async f=>[f,digest(await readFile(at(f)))]));
  return {format:'receipt-windows-1',application:await applicationHash(),plan:windowPlan('official'),sources:Object.fromEntries(sources)};
}
