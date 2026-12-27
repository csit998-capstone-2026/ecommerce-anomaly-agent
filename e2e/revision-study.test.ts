import assert from 'node:assert/strict';
import {test} from 'node:test';
import {design,runStudy,validate,stamp} from '../scripts/revision-study.ts';
import {casesFor} from '../scripts/market/generate.ts';
import {confirmationData} from '../scripts/confirmation.ts';
import {selection} from '../scripts/workbench-study.ts';
import {digestOf} from '../src/runtime/requests.ts';
import {maskedCase,twin} from '../scripts/revision-pairs/cases.ts';

test('L52–59: preserve unfilled and masked denominators and detect scope, order and manifest changes',async()=>{
  const sample=casesFor('development',8);
  const groups=[
    {family:'market',items:sample.filter(x=>['supplyHidden','visitsHidden','natural'].includes(x.truth.scenario))
      .map(x=>({input:x.input,mask:twin(sample,x.input)}))},
    {family:'historical',items:[{input:confirmationData().inputs[0]}]},
    {family:'public',items:[{input:(await selection())[2].items[0]}]},
    {family:'stress',items:[0,5,10,15,18,61,95].map(n=>maskedCase(sample,n))}
  ];
  const shape={market:3,historical:1,public:1,stress:7};
  const a=await stamp();
  const output=await runStudy(groups);
  validate(output,shape);
  assert.equal(output.groups[0].totals.available,2);
  assert.equal(output.groups[0].totals.completed,2);
  assert.equal(output.groups[0].totals.revisions,4);
  assert.equal(output.groups[0].totals.zeros,6);
  assert.equal(output.groups[1].totals.available,0);
  assert.equal(output.groups[2].totals.revisions,0);
  assert.equal(output.groups[3].totals.available,7);
  assert.equal(output.totals.parents,12);
  assert.ok(output.totals.replaced&&output.totals.appended);
  assert.equal(output.service.completed,output.totals.parents+output.totals.revisions+output.totals.completed);
  assert.equal(output.service.receipts,output.totals.revisions);
  assert.equal(output.service.replayed,2*output.totals.revisions);
  assert.equal(output.digest,digestOf(output.groups));
  assert.deepEqual(a,await stamp());
  assert.throws(()=>validate(output,design));
  for(const edit of [
    x=>x.groups[0].rows.reverse(),x=>x.totals.parents++,x=>x.totals.beforeMatched++,
    x=>x.groups[2].rows.pop(),x=>x.groups[0].rows[1].proof='a',
    x=>x.groups[1].rows[0].version=x.groups[0].rows[0].version,
    x=>x.service.replayed--,x=>x.service.reads--,x=>x.service.receipts--,x=>x.service.conflicts++,
    x=>x.groups[2].totals.available++,x=>x.groups[0].rows[1].steps.length=0,
    x=>x.groups[0].rows[1].end=false,x=>x.groups[0].rows[1].steps[0].zero=-1,
    x=>x.groups[0].rows[1].steps[0].kept=-1,x=>x.groups[0].rows[1].control=null
  ] as ((x:any)=>unknown)[]){
    const broken=structuredClone(output);edit(broken);
    assert.throws(()=>validate(broken,shape),String(edit));
  }
});
