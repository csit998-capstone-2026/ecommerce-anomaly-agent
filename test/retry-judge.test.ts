import test from 'node:test';
import assert from 'node:assert/strict';
import {states,profile,scenario} from '../scripts/retry-budget/sample.ts';
import {score} from '../scripts/retry-budget/score.ts';
import {adopt,pairedLoss,regrets,summary} from '../scripts/retry-budget/judge.ts';

test('B17–B21: one pair per configuration, stratified resampling and strict threshold decisions',()=>{
  const d=[.01,.01,-.004,-.004,0,0];
  const layers=[2,2,4,4,5,5];
  const v=pairedLoss(d,layers);
  assert.deepEqual(v,{difference:.002,interval:[.002,.002],better:2,tied:2,worse:2});
  assert.deepEqual(v,pairedLoss(d,layers));assert.throws(()=>pairedLoss([],[]));
  assert.throws(()=>pairedLoss([1,NaN],[0,0]));assert.throws(()=>pairedLoss([1,.2],[0]));
  const ok={gain:.001,referenceLower:.0001,singleLower:.0002,halfGain:.000001,zeroBreaches:true,
    missingMatches:true,worst:-.005};
  assert.equal(adopt(ok).passed,true);
  for(const [k,value] of Object.entries({gain:.000999999,referenceLower:0,singleLower:-.01,
    halfGain:0,zeroBreaches:false,missingMatches:false,worst:-.005001})){
    const fail=adopt({...ok,[k]:value});
    assert.equal(fail.passed,false,k);assert.deepEqual(fail.failed,[k]);
  }
  assert.equal(adopt({...ok,worst:NaN}).passed,false);
});

test('B19: endpoint regret is computed before aggregation, excludes the separate first-choice comparator, and keeps realized and uniform separate',()=>{
  const p=profile('development',0);
  const i=score(scenario(p,'independent')),c=score(scenario(p,'common'));
  i.methods.oracle.success=.99;c.methods.oracle.success=.95;
  i.methods.balanced.success=.97;c.methods.balanced.success=.939;
  i.methods.reference.success=.99;c.methods.reference.success=.93;
  i.methods.oracle.uniform=.99;c.methods.oracle.uniform=.95;
  i.methods.balanced.uniform=.982;c.methods.balanced.uniform=.938;
  const v=regrets(i,c,'balanced');
  assert.deepEqual(v,{actual:.02,uniform:.012});
  assert.deepEqual(regrets(i,c,'reference').actual,.02);
  assert.throws(()=>regrets(c,i,'reference'));
  assert.throws(()=>regrets(i,{...c,index:c.index+1},'balanced'));
  const moved=structuredClone(c);moved.methods.balanced.selection='different';
  assert.throws(()=>regrets(i,moved,'balanced'));
});
test('B21–B26: reject duplicate, missing, reordered and inconsistent cases, preserve ordinary retry as the comparator',()=>{
  const rows=Array.from({length:4},(_,i)=>states.map(state=>score(scenario(profile('development',i),state)))).flat();
  const r=summary(rows,4,false);
  assert.equal(r.profiles,4);
  assert.equal(r.cases.common.n,256);
  assert.equal(r.cases.common.methods.reference.over,0);
  assert.equal(r.paired.reference.better+r.paired.reference.worse+r.paired.reference.tied,4);
  assert.equal(r.cases.common.methods.oracle.success>=r.cases.common.methods.balanced.success,true);
  assert.throws(()=>summary(rows.slice().reverse(),4,false));
  assert.throws(()=>summary(rows.slice(0,-1),4,false));
  const invalid=structuredClone(rows);
  invalid[0]!.methods.reference.cost++;
  assert.throws(()=>summary(invalid,4,false));
  const sw=structuredClone(rows);
  sw.find(x=>x.state==='missing')!.methods.balanced.selection='unverified';
  assert.throws(()=>summary(sw,4,false));
});
