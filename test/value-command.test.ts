import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

test('demo:values can be repeated without saving a second copy of the example',async()=>{
  const path='offline/value-review.html';
  const original=await readFile(path,'utf8');
  const run=()=>promisify(execFile)(process.execPath,[resolve('scripts/review-values.ts'),'--demo']);
  const [a,b]=await Promise.all([run(),run()]);
  assert.ok(a.stdout.includes(path));assert.equal(b.stdout,a.stdout);
  assert.match(a.stdout,/680/);assert.match(a.stdout,/827/);
  assert.equal(original,await readFile(path,'utf8'));
});
