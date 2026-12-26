import assert from 'node:assert/strict';
import { test } from 'node:test';
import { challenge, scenarios, corpusDigest } from '../scripts/operator-corpus.ts';
import { validateBusinessDataset } from '../src/data/json-tools.ts';

test('new challenge uses matched cases without giving the observer the generating scenario or cost',()=>{
  const inputs=[...challenge('development')];
  assert.equal(inputs.length,120);
  assert.equal(new Set(inputs.map(x=>x.input.diagnosisCase.caseId)).size,120);
  assert.equal(scenarios.length,20);
  for(const {input,label,prices} of inputs){
    validateBusinessDataset(input);
    assert.deepEqual(Object.keys(input).sort(),['diagnosisCase','observations','provenance','synthetic']);
    assert.equal(label.caseId,input.diagnosisCase.caseId);
    assert.ok(prices.stock_on_hand>0&&prices.price>0);
    assert.ok(!input.diagnosisCase.caseId.includes(label.scenario));
  }
  for(const sku of new Set(inputs.map(x=>x.input.diagnosisCase.skuId))){
    const group=inputs.filter(x=>x.input.diagnosisCase.skuId===sku);
    assert.equal(new Set(group.map(x=>x.label.scenario)).size,20);
    assert.equal(new Set(group.map(x=>JSON.stringify(x.prices))).size,1);
  }
  assert.deepEqual(corpusDigest('development'),corpusDigest('development'));
  const later=challenge('confirmation').next().value!;
  assert.ok(!inputs.some(x=>x.input.diagnosisCase.skuId===later.input.diagnosisCase.skuId));
});
