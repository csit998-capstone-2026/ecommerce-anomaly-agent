import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {versionOf} from '../src/runtime/requests.ts';
import {writeSample} from '../scripts/market-study.ts';

const bytes=(file:string)=>readFile(new URL('../'+file,import.meta.url),'utf8');

for(const [name,scenario,answer,total,control,relaxed] of [
  ['noise','natural','conversion_decline',106,106,'defer'],
  ['late','lateSupply','traffic_decline',39,82,'traffic_decline'],
] as const){
  test('R360–361: '+scenario+' import contains exactly observed rows, matches the real API and two separate criteria',async()=>{
    const text=await bytes('examples/market-'+name+'.json');
    assert.equal(text,writeSample('confirmation',0,scenario)+'\n');
    const x=JSON.parse(text);
    const trials=JSON.parse(await bytes('eval/results/market-confirmation.json')).rows;
    const http=JSON.parse(await bytes('eval/results/market-http.json')).rows;
    const match=(r:{id:string})=>r.id===x.diagnosisCase.caseId;
    const record=trials.find(match),api=http.find(match);
    assert.equal(api.inputVersion,versionOf(x));
    assert.equal(api.decision,answer);
    assert.equal(record.cells.adaptive4.decision,answer);
    const t=record.truth;
    assert.deepEqual([t.before,t.after,t.noPrimary,t.primary,t.loose],[149,total,control,'defer',relaxed]);
    assert.ok(!('truth'in x||'costs'in x));
    assert.equal(x.synthetic,true);
  });
}
