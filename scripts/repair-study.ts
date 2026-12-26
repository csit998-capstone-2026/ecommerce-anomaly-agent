import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {runStudy} from '../eval/repair-study.ts';
import {readRepairInput,resultPath,repairSources} from '../eval/repair-sources.ts';

const mode=process.argv[2];
assert.ok(['--check','--record'].includes(mode),'Supply --record to save a new trial or --check to reproduce it');
const before=await repairSources();
const {summary,rows}=await runStudy();
assert.deepEqual(await repairSources(),before,'Study changed while running');
const {all,controls,recoverable:r,denied}=summary;
assert.equal(all.inputs,12);
assert.equal(controls.n,24);
assert.ok(r.n>0&&denied.n>0);
const payload={schema:'snapshot-repair-1',source:before,summary,rows,
  rowsDigest:hash('sha256',JSON.stringify(rows))};
if(mode==='--record')await writeFile(new URL('../'+resultPath,import.meta.url),JSON.stringify(payload)+'\n',{flag:'wx'});
else assert.deepEqual(payload,JSON.parse((await readRepairInput(resultPath)).toString()));
console.log(hash('sha256',await readRepairInput(resultPath)));
for(const [label,g] of Object.entries({all,controls,recoverable:r,denied,...summary.byFault})){
  console.log(label,g.n,'matched (late/restart/index/local)',[g.late,g.restart,g.single,g.local].map(m=>m.matched).join('/'),
    'local held/isolated/wrong',g.local.held,g.local.isolated,g.local.wrong,
    'paired',g.matchedPairs,'saved',g.savedCalls,'work',g.savedWork);
}
console.log('recoverable totals',r.restart.calls,r.local.calls,'cost',r.restart.work,r.local.work,
  'fewer',r.fewer,'more',r.more);
console.log('local violations',all.local.costViolations,all.local.forbidden);
assert.equal(controls.local.matched,controls.n,'New behavior differs from the uncontested reference');
assert.equal(all.local.wrong+all.local.costViolations+all.local.forbidden,0);
