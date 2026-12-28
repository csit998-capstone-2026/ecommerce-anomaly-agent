import {test} from 'node:test';
import assert from 'node:assert/strict';
import {casesFor} from '../scripts/market/generate.ts';
import {compare} from '../scripts/immutable/measure.ts';
import {inputs,finalDecision,groupEntry,recordOf} from '../scripts/fixed-study.ts';

test('R478/481: exactly one declared group per case, all four families and no labels reach the diagnosis',async()=>{
  const groups=await inputs();
  assert.deepEqual(groups.map(c=>[c.id,c.files.length,new Set(c.files.map(x=>x.group)).size]),[
    ['market',1248,96],['historical',288,24],['stress',960,48],['public',60,60]]);
  const versions=new Set<string>();
  for(const {files} of groups)for(const {group,data,version} of files){
    assert.ok(group);assert.ok(!versions.has(version));versions.add(version);
    assert.ok(Object.keys(data).every(k=>['diagnosisCase','synthetic','provenance','observations'].includes(k)));
  }
  assert.equal(versions.size,2556);
});
test('R480: a tie cannot be described as superiority, a single lost fact defeats the equivalence gate',async()=>{
  const file=groupEntry('market',casesFor('confirmation',4)[10]!.input);
  const raw=await compare(file.data,4);
  const rows=[{...recordOf(file),pair:raw}];
  const pilot=finalDecision([{limit:4,rows},{limit:2,rows:[{...recordOf(file),pair:await compare(file.data,2)}]}]);
  assert.equal(pilot.equivalent,true);assert.equal(pilot.saves,true);
  assert.equal(pilot.betterThanSimple,false);
  const changed=structuredClone(rows);changed[0]!.pair.project.view='1'.repeat(64);
  const fail=finalDecision([{limit:4,rows:changed},{limit:2,rows:[{...recordOf(file),pair:await compare(file.data,2)}]}]);
  assert.equal(fail.equivalent,false);assert.equal(fail.pass,false);
  assert.throws(()=>finalDecision([{limit:4,rows}]));
  assert.throws(()=>finalDecision([{limit:4,rows:rows.concat(rows)},{limit:2,rows}]));
});
