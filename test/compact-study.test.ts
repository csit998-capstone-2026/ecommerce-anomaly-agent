import {test} from 'node:test';
import assert from 'node:assert/strict';
import {casesFor} from '../scripts/market/generate.ts';
import {confirmationData} from '../scripts/confirmation.ts';
import {compute,inspect,sourceState} from '../scripts/compact-study.ts';

test('L41–L47: calibration, product identity, format stress cases and signed results are reproducible',async()=>{
  const dev=casesFor('development',0).map(x=>x.input);
  const market=casesFor('confirmation',1).map(x=>x.input);
  const history=confirmationData().inputs;
  const prior=history.filter(x=>x.diagnosisCase.skuId===history[0]!.diagnosisCase.skuId);
  assert.equal(prior.length,12);
  const sets=[{family:'market' as const,items:market},{family:'historical' as const,items:prior}];
  const data=await compute(dev,sets);
  assert.equal(data.calibration.reports,13);
  assert.equal(data.overall.original.reports,25);
  assert.equal(data.overall.original.texts,data.groups[0].base.texts+data.groups[1].base.texts);
  assert.deepEqual(data.intervals.strata,[1,1]);
  assert.deepEqual(data,await compute(dev,sets));
  const stamp=await sourceState();
  for(const k of ['scripts/compact-count/counter.js','test/compact-study.test.ts','specs/008-local-agent/compact-count.md'])
    assert.match(stamp.sources[k],/^[a-f0-9]{64}$/);
  const spec={development:13,market:13,historical:12};
  inspect(data,spec);
  for(const mutate of [
    v=>v.groups[0].base.budgets[1].cells.compact.full=0,v=>v.groups[0].base.under.compact++,
    v=>v.calibration.model[0].seen++,v=>v.overall.long.reports--,v=>v.overall.original.under.compact++,
    v=>v.gate.result.consider=!v.gate.result.consider,v=>v.overall.original.budgets[0].cells.counted.empty--,
    v=>v.groups.pop(),v=>v.tableBytes+=1,v=>v.intervals.strata[0]++,v=>v.versions='a'
  ] as ((x:any)=>void)[]){
    const fake=structuredClone(data);mutate(fake);assert.throws(()=>inspect(fake,spec),String(mutate));
  }
  await assert.rejects(compute(dev,[{family:'market',items:dev}]));
  await assert.rejects(compute(dev,[{family:'market',items:market.slice(0,12)}]));
  await assert.rejects(compute(dev,[{family:'market',items:market.concat(market)}]));
});
