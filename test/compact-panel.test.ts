import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {localTokenizer} from '../src/experiments/replay.ts';
import {inspectInput,runDiagnosis} from '../scripts/standalone/engine.js';
import {compileTable} from '../scripts/compact-count/table.ts';
import {methods,optionsFor,calibrate} from '../scripts/compact-count/score.ts';
import {assess,panel,productIntervals,decision,checkPanel,limits} from '../scripts/compact-count/panel.ts';

const exact=await localTokenizer(),table=await compileTable();
const options=optionsFor(table,calibrate([],exact),exact);
const samples=[];
for(const k of ['01','02','04']){
  const x=await inspectInput(await readFile('data/mock-v1/files/examples/sample-'+k+'.json','utf8'));
  samples.push(await runDiagnosis(x,x.inputVersion));
}
const kept=samples.map(r=>assess(r,'original',options));
const primary=panel(kept);
test('L41–45: secondary formats use identical evidence and preserve original comparisons and denominators',()=>{
  assert.deepEqual(limits,[0,16,32,48,64,128,256,512,1024]);
  assert.equal(primary.reports,3);assert.ok(primary.dual>0&&primary.present>0);
  checkPanel(primary,'original');
  assert.equal(primary.under.compact,0);
  const f=primary.budgets.find(t=>t.budget===0)!;
  for(const method of methods){
    assert.equal(f.cells[method].empty,3);assert.equal(f.cells[method].overflow,0);
    assert.equal(f.cells[method].validItems,0);assert.equal(f.cells[method].actual,0);
    assert.ok(f.feasible===0);
  }
  const ref=primary.budgets.find(t=>t.budget===32)!;
  for(const mode of ['short','long','mixed'] as const){
    const sub=panel(samples.map(r=>assess(r,mode,options)));
    checkPanel(sub,mode);assert.equal(sub.dual,primary.dual);
    assert.deepEqual(sub.budgets.map(t=>t.budget),[32,1024]);
    assert.equal(ref.feasible,sub.budgets[0].feasible);
    assert.ok(sub.under.compact===0);
  }
  for(const t of primary.budgets){
    assert.equal(t.cells.counted.overflow,0);
    assert.equal(t.cells.counted.changed,0);
    assert.equal(t.cells.counted.actual,t.cells.counted.charge);
    if(t.budget===32||t.budget===1024)for(const k of methods){
      for(const key of ['both','validFull'] as const){
        const {win,tie,loss,delta}=t.pairs![k][key];
        assert.equal(win+tie+loss,primary.reports);
        assert.equal(delta,t.cells.compact[key]-t.cells[k][key]);
      }
    }
  }
  const changed=structuredClone(primary);changed.budgets[0].cells.compact.both++;
  assert.throws(()=>checkPanel(changed,'original'));
  const broken=structuredClone(primary);broken.budgets[1].cells.compact.overflow=4;
  assert.throws(()=>checkPanel(broken,'original'));
  assert.throws(()=>panel([]));
  assert.throws(()=>panel([...kept,assess(samples[0],'short',options)]));
  assert.notEqual(assess(samples[0],'original',{...options,compact:()=>1}).under.compact,0);
});
test('L42: paired intervals resample products within strata and keep their repeated conditions together',()=>{
  const grouped=[[kept.slice(0,2)],[kept.slice(2)]];
  const one=productIntervals(grouped);
  assert.deepEqual(one,productIntervals(grouped));
  assert.equal(one.draws,4096);
  assert.deepEqual(one.strata,[1,1]);
  const t=primary.budgets.find(r=>r.budget===32)!;
  for(const k of methods){
    const diff=t.cells.compact.both-t.cells[k].both;
    assert.deepEqual(one.both[k],[diff/primary.dual,diff/primary.dual]);
    assert.deepEqual(one.full[k][0],one.full[k][1]);
  }
  assert.throws(()=>productIntervals([[kept.slice(0,1),kept.slice(1)]]));
  assert.throws(()=>productIntervals([[]]));
});
test('L43: do not promote if the safety, support, price or identifier checks fail, including equality at strict gates',()=>{
  const x={cost:16384,under:0,over:0,eligible:100,both:90,threshold:90,density:80,bytes:81,ideal:91,
    full:90,whole:60,digits:89,reference:100};
  assert.equal(decision(x).consider,true);
  for(const patch of [{cost:16385},{under:1},{over:1},{eligible:0},{threshold:91},{density:90},{bytes:90},{ideal:92},
    {digits:90},{whole:90},{full:89,digits:86},{reference:0}])
    assert.equal(decision({...x,...patch}).consider,false,JSON.stringify(patch));
});
