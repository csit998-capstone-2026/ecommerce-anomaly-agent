import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {operatorCode} from '../eval/operator-provenance.ts';
import {verifyEquivalence,verifyInitial,originals,certification} from '../eval/operator-equivalence.ts';
import {operatorReview,readReviewInput} from '../src/experiments/operator-review.ts';

test('R32: exact version and both independent row digests are necessary for a replay attestation',async()=>{
  const source=await operatorCode();
  const proof=JSON.parse(await readFile(certification,'utf8'));
  verifyEquivalence(proof,source);
  for(const mutation of [
    {source:{...source,digest:'00'}},
    {runs:proof.runs.slice(1)},
    {runs:[proof.runs[0],proof.runs[0]]},
    {runs:[{...proof.runs[0],count:1},proof.runs[1]]},
    {runs:[{...proof.runs[0],actual:'00'},proof.runs[1]]},
    {runs:[{...proof.runs[0],archived:'00'},proof.runs[1]]},
    {finishedAt:'invalid'},{startedAt:'2999-12-01T00:00:00Z'}]){
    assert.throws(()=>verifyEquivalence({...proof,...mutation},source));
  }
  for(const spec of originals){
    const bytes=await readFile('eval/results/'+spec.file);
    verifyInitial(spec,bytes);
    assert.throws(()=>verifyInitial(spec,Buffer.concat([bytes,Buffer.from(' ')])));
  }
  for(const suffix of ['operator-equivalence.json','operator-equivalence-v2.json','operator-index-v2.json',
    'operator-index-v3.json','operator-equivalence-v3.json','src/algorithms/price-threshold.ts',
    'operator-index-v4.json','operator-equivalence-v4.json','operator-index-v5.json','operator-equivalence-v5.json','operator-index-v6.json','src/algorithms/count-ratios.ts','src/algorithms/onset-gap.ts']){
    await assert.rejects(operatorReview(async name=>name.endsWith(suffix)?
      Buffer.from('{}'):readReviewInput(name)),suffix);
  }
});
