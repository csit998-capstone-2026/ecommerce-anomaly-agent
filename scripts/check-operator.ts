import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { reviewInputs,operatorReview } from '../src/experiments/operator-review.ts';

const mode=process.argv[2]??'--check';
assert.ok(['--check','--index','--reproduce'].includes(mode));
const dir=new URL('../',import.meta.url);
const before=await reviewInputs();
for(const task of ['dispatch-study','evidence-study','routing-study','operator-study']){
  const flag=task==='operator-study'&&mode==='--reproduce'?mode:'--check';
  await promisify(execFile)(process.execPath,['scripts/'+task+'.ts',flag],{
    cwd:fileURLToPath(dir),maxBuffer:1048576,
  });
  console.log(task,flag,'OK');
}
const {stamp}=await reviewInputs();
assert.deepEqual(stamp,before.stamp,'Study inputs changed while checking');
if(mode==='--index')await writeFile(new URL('eval/results/operator-index-v6.json',dir),JSON.stringify(stamp,null,2)+'\n',{flag:'wx'});
const data=await operatorReview();
assert.equal(data.fingerprint,stamp.digest);
console.log('Operator review OK',data.fingerprint);
