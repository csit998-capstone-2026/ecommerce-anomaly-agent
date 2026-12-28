import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {engine} from '../scripts/retry-budget/recommend.ts';
import {experimentData,chooserSource,renderRetry,retryModule} from '../scripts/retry-display.ts';

test('B29–30 actual planning code and browser planning agree for each quote, label and assignment',async()=>{
  const sample=runInNewContext(await chooserSource()+'\n;retryExample') as Function;
  for(const remaining of [0,1,2,3])for(const price of [1,2,3])for(const group of ['different','same','missing']){
    const a={id:'A',cost:1,p:.9,group:'inventory'};
    const b={id:'B',cost:2,p:.95,group:a.group};
    const c={id:'C',cost:price,p:.8,group:group==='different'?'warehouse':group==='same'?a.group:undefined};
    const plan=engine.plan([b,c],remaining,a);
    for(let slot=0;slot<64;slot++){
      const value=sample(remaining,price,group,slot);
      assert.equal(JSON.stringify(value.plan),JSON.stringify(plan));
      assert.equal(value.choice,engine.pick(plan,'balanced',slot));
      assert.equal(value.cost,value.choice==='B'?2:value.choice==='C'?price:0);
    }
  }
});

test('B31–33 fixed summaries and rows are pinned before either view loads',async()=>{
  const data=await experimentData();
  assert.deepEqual(Object.keys(data),['confirmation','development','legacy']);
  assert.deepEqual(Object.values(data).map((v:any)=>v.profiles),[320,64,96]);
  for(const file of ['plan.json','confirmation.json','development.json','legacy.json','confirmation.ndjson','development.ndjson','legacy.ndjson']){
    await assert.rejects(experimentData(async name=>Buffer.concat([await readFile(name),Buffer.from(name.endsWith(file)?' ':'')])));
  }
  const page=await renderRetry(),bridge=await retryModule();
  assert.equal(page,await readFile('offline/retry-review.html','utf8'));
  assert.ok((await readFile('scripts/followup/ui/bridge.js','utf8')).includes(bridge));
  for(const view of [page,bridge]){
    assert.doesNotMatch(view,/\bfetch\s*\(|\.innerHTML|localStorage|sessionStorage|\beval\s*\(|XMLHttpRequest|navigator\.|new WebSocket/i);
    assert.ok(view.includes(await chooserSource()));
    assert.ok(Buffer.byteLength(view)<170000);
  }
  assert.match(page,/connect-src 'none'/);
  for(const tag of ['script','style']){
    const block=page.match(new RegExp('<'+tag+'>([\\s\\S]+?)</'+tag+'>'))?.[1];
    assert.ok(block);assert.ok(page.includes(tag+"-src 'sha256-"+hash('sha256',block,'base64')+"'"));
  }
});
