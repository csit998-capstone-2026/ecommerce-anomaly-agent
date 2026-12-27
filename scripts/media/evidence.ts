import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {identity} from '../desk-study.ts';
import {readLog} from '../desk-study/review.ts';
import {lock,parse as checkRace} from '../desk-contention.ts';
import {copyLock,validate} from '../copy-study.ts';
import {repeatView} from '../desk-contention/summary.ts';
import {signature} from '../media-observation.ts';
import {parse,validateTrial,closeSurvey} from './inspect.ts';

const sha=(v:Buffer|string)=>hash('sha256',v);
const prefix='eval/results/';
const pin:Record<string,[string,string]>={
  first:['eval/archive/desk-open-1.ndjson','9a5a8572fcbd73f4282d122e827735a2989b761dc8367909f6a8b124a34670cb'],
  second:['eval/archive/desk-open-2.ndjson','8e22183879f6bb8a7e01b720e376261ae3c8a31ec1a6041e144c6b618d102e5d'],
  third:['eval/archive/desk-open-3.ndjson','26ba8131a95595ab616d555396aaa256cc799ddce60fa07efafe4c35ff298948'],
  fixed:[prefix+'desk-fixed-1.ndjson','ae324802929ca6d2161d2afdeb9f72c99e85a02cf49b4902a54db818b844109b'],
  repeat:[prefix+'desk-fixed-2.ndjson','373fc91e49d9e61183771aa0ef3bfdf3568b99a6c538875132b260eba202bfc6'],
  summaries:[prefix+'desk-fixed-summary.json','ac65cd45ed62e10828677ed4c6c079ef774ec8a3d3cf553ac168396ad2aa3d8b'],
  copies:[prefix+'desk-fixed-copies.ndjson','58fc2a6b42db1d9e9840675cec093f9a8ce12b65d0c1916245a125c47ccf4a23'],
  crossed:[prefix+'desk-fixed-crossed.ndjson','0219e204a7b66f13fdf3ef6d393e4a9d23375fe1676ebbc367277367720694ef'],
  trial:[prefix+'media-trial.ndjson','e97b019a2a0549b758e1a0cf21fa1ce696c98ae4c531e2d85c319b2035fdc61d'],
};
export async function sources():Promise<Record<string,string>>{
  const results=await Promise.all(Object.entries(pin).map(async([key,[file]])=>[key,await readFile(file,'utf8')]));
  return Object.fromEntries(results);
}

export async function originalConnection(archive?:Buffer){
  const bytes=archive??await readFile('scripts/desk-origin/before-journal.json');
  assert.equal(sha(bytes),'37949dd80c961922a9c14f4a5b1665a9d6cd3b25e21193a4db1b6ef41138cd02');
  const {files,engine}=await identity();
  files['scripts/followup/connection.ts']=sha(JSON.parse(bytes.toString()).join('\n'));
  return sha(JSON.stringify({files,engine}));
}

// Only aggregated counts survived the first repetition. Check internal
// consistency; per-receipt validation is possible for the recorded run only.
function checkSummary(value:any,stamp:string,complete:ReturnType<typeof validate>){
  assert.equal(value.action,'--repeat');assert.equal(value.stamp,stamp);assert.match(value.digest,/^[a-f0-9]{64}$/);
  const r=value.result;
  for(const k of ['mode','n','mid','historyChecks','receiptChecks','bindingChecks'] as const)assert.equal(r[k],complete[k]);
  for(const k of ['items','closed','tasks','reads','events'])assert.equal(r.end[k],complete.end[k]);
  assert.equal(r.orders.prior.after,16);assert.equal(r.orders.later.after,0);assert.equal(r.orders.part.after,16);
  for(const k of ['actions','orders'] as const){
    let total=0;
    assert.deepEqual(Object.keys(r[k]).sort(),Object.keys(complete[k]).sort());
    for(const group of Object.values(r[k]) as {n:number;after:number}[]){
      assert.equal(group.n,16);assert.ok(Number.isInteger(group.after)&&group.after>=0&&group.after<=16);
      total+=group.after;
    }
    assert.equal(total,r.included);
  }
}
export async function proof(raw:Record<string,string>){
  assert.deepEqual(Object.keys(raw).sort(),Object.keys(pin).sort());
  const files:Record<string,string>={};
  for(const [name,[,expected]] of Object.entries(pin)){
    assert.equal(sha(raw[name]!),expected,name);files[name]=expected;
  }
  const current=(await identity()).digest,before=await originalConnection();
  const capacity=['first','second','third','fixed','repeat'].map((k,i)=>readLog(raw[k]!,i<3?before:current,'capacity'));
  assert.deepEqual(capacity.map(r=>r.status),['failed','failed','complete','complete','complete']);
  assert.deepEqual(capacity.map(r=>r.rows),[49,185,500,500,500]);
  for(let i=1;i<capacity.length;i++)assert.ok(capacity[i]!.when>capacity[i-1]!.when);
  const first=JSON.parse(raw.summaries!);
  const trialStamp=await signature();
  const trial=validateTrial(parse(raw.trial!,trialStamp,'trial'));
  const watch=raw.watch?closeSurvey(parse(raw.watch,trialStamp,'watch')):null;
  const crossedStamp=await lock(),copyStamp=await copyLock();
  const crossed=checkRace(raw.crossed!,crossedStamp,false);
  const copies=validate(raw.copies!,copyStamp,files.copies!);
  repeatView(first.contention,crossedStamp);checkSummary(first.copy,copyStamp,copies);
  return {files,current,before,capacity,first,crossed,copies,trial,watch};
}
