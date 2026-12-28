import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {hash} from 'node:crypto';
import {reviewTrial} from '../scripts/long-run-review.ts';
import {renderService,verifyPackage} from '../scripts/service-board.ts';

const bytes=readFileSync('eval/archive/operator-interrupted.ndjson');

test('R326–327: only whole batches with independent byte pins can be released, a preview is explicit and reproducible',async()=>{
  const entry=await reviewTrial('interrupted',bytes);
  const short=bytes.subarray(0,bytes.indexOf(10,bytes.indexOf(10)+1)+1);
  const sample=await reviewTrial('interrupted',short);
  assert.throws(()=>renderService([],{preview:true}));
  assert.throws(()=>renderService([entry,sample],{preview:true}));
  assert.throws(()=>renderService([entry],{preview:false}));
  await assert.rejects(verifyPackage({interrupted:bytes}, {interrupted:entry.checksum}));
  await assert.rejects(verifyPackage({interrupted:bytes}, {interrupted:sample.checksum}));
  const html=renderService([entry],{preview:true});
  assert.equal(renderService([entry],{preview:true}),html);
  assert.ok(!html.includes('@@'));
  assert.match(html,/预览/);
  assert.match(html,/修复前版本/);
  assert.ok(!html.includes(JSON.parse(bytes.toString().split('\n')[1]!).result));
  assert.ok(!html.includes('samples/')&&!html.includes('examples/')&&!html.includes('src/'));
  const script=html.match(/<script>([\s\S]+?)<\/script>/)![1]!;
  assert.ok(html.includes("script-src 'sha256-"+hash('sha256',script,'base64')+"'"));
  assert.doesNotMatch(script,/\.innerHTML|\.insertAdjacentHTML|document\.write\(/);
  assert.ok(renderService([sample],{preview:true}).includes('预览'));
});
