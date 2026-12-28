import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {reviewTrial,trialKeys,type Review,type Trial} from './long-run-review.ts';

type Documents<T>=Partial<Record<Trial,T>>;

export async function verifyPackage(raw:Documents<Buffer>,pins:Documents<string>){
  assert.deepEqual(Object.keys(raw).sort(),[...trialKeys].sort());
  assert.deepEqual(Object.keys(pins).sort(),[...trialKeys].sort());
  const batches:Review[]=[];
  for(const key of trialKeys){
    assert.equal(hash('sha256',raw[key]!),pins[key],key+' raw file has changed');
    batches.push(await reviewTrial(key,raw[key]!));
  }
  required(batches);
  return batches;
}

function required(items:Review[]){
  assert.deepEqual(items.map(x=>x.trial),[...trialKeys]);
  const [old,repeat,guarded,before,current]=items;
  assert.equal(old!.checksum,'307f5f835817d37bad2fb33d579f382442da71217560c95272ff55297acd981b');
  assert.equal(old!.state,'unfinished');
  assert.equal(old!.finished,373);
  assert.equal(old!.version,repeat!.version);
  for(const run of [repeat!,guarded!,before!,current!]){
    assert.ok(['closed','timing-failed'].includes(run.state));
    assert.equal(run.finished,run.planned);
    assert.equal(run.trailingBytes,0);
    assert.equal(run.combinations,65);
    assert.ok(run.probes);
  }
  assert.ok(current!.qualified,'Current version failed qualification');
}

const source=(file:string)=>readFileSync(new URL('../docs/service-board/'+file,import.meta.url),'utf8').trim();

export function renderService(batches:Review[],{preview}:{preview:boolean}){
  assert.ok(batches.length>0&&batches.every(x=>trialKeys.includes(x.trial)));
  assert.equal(batches.length,new Set(batches.map(x=>x.trial)).size);
  if(!preview)required(batches);
  const data=JSON.stringify({preview,batches}).replaceAll('<','\\u003c');
  const code=source('view.js').replace('/* SERVICE_DATA */',()=>data);
  const html=source('template.html')
    .replace('@@STYLE@@',()=>source('view.css'))
    .replace('@@SCRIPT@@',()=>code)
    .replace('@@HASH@@',()=>hash('sha256',code,'base64'))
    .replace('@@VERSION@@',preview?'离线预览':'离线复核');
  assert.ok(!html.includes('@@'));
  return html+'\n';
}
