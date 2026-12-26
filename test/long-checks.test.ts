import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkHttp,checkBrowser,checkRoundTrip} from '../scripts/check-rehearsal.ts';
import {rehearsalPlan} from '../scripts/browser-rehearsal.ts';

const at=(i:number)=>new Date(Date.UTC(2026,1,1,1,i)).toISOString();
test('round-trip validation distinguishes exact reproduction from ground-truth accuracy',()=>{
  const rows=[{label:{caseId:'a',primary:'defer'},default:{decision:'stockout',reads:['units_sold','visitors']}},
    {label:{caseId:'b',primary:'defer'},default:{decision:'defer',reads:['units_sold','visitors']}}];
  const events=rows.map((r,i)=>({id:r.label.caseId,decision:r.default.decision,matchedReference:!!i,reads:2,at:at(i),ms:5}));
  const data={startHash:'v',finishHash:'v',planned:2,step:60000,passed:2,matchedReference:1,failures:[],events};
  const stats=checkRoundTrip(data,rows,'v');
  assert.equal(stats.total,2);
  assert.equal(stats.correct,1);
  assert.throws(()=>checkRoundTrip({...data,events:[events[0],events[0]]},rows,'v'));
  assert.throws(()=>checkRoundTrip({...data,matchedReference:2},rows,'v'));
});
const batch={plannedRounds:5,intervalMs:60000,successes:30,distinctCases:6,expiredChecks:10,failures:[],
  initialSourceSha256:'source',
  rounds:Array.from({length:5},(_,i)=>({round:i+1,at:at(i),retained:Math.min(20,(i+1)*6),elapsedMs:100+i}))};
test('a completed server run must account for expiry and the complete retained history',()=>{
  const stats=checkHttp(batch,'source');
  assert.equal(stats.p50,102);
  assert.equal(stats.p95,104);
  for(const change of [{successes:29},{expiredChecks:8},{rounds:batch.rounds.slice(1)},
    {failures:[{message:'interrupted'}]},{initialSourceSha256:'other'}]){
    assert.throws(()=>checkHttp({...batch,...change},'source'));
  }
});
test('a completed browser run cannot silently omit a display or mix application versions',()=>{
  const runs=rehearsalPlan().map((v,i)=>({...v,n:i+1,at:at(i),passed:true,elapsedMs:500}));
  const data={planned:runs.length,intervalMs:60000,successes:runs.length,failures:[],runs,
    startHash:'v',finishHash:'v',finishedAt:at(runs.length)};
  const result=checkBrowser(data,'v');
  assert.equal(result.total,160);
  for(const change of [{finishHash:''},{runs:runs.slice(1)},{runs:[runs[1],...runs.slice(1)]},
    {runs:[{...runs[0],passed:false},...runs.slice(1)]}]){
    assert.throws(()=>checkBrowser({...data,...change},'v'));
  }
});
