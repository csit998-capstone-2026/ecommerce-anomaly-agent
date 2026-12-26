import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSelection } from '../eval/token-crosscheck.ts';
import { casesForValidation } from '../eval/m2-balanced.ts';

test('context experiments require the named counterevidence and recompute actual budget use',()=>{
  const task = casesForValidation().next().value!;
  const item = task.chunks.find(c => c.category === 'counter_evidence')!;
  const chosen = [{id:item.id,text:item.fullText}];
  const wrong = {...task,key:[{ids:[item.id+'-unrelated'],fact:item.fullText,counter:true}]};
  assert.equal(checkSelection(wrong,chosen,()=>task.budget).counter,0);
  const exact = {...task,key:[{ids:[item.id],fact:item.fullText,counter:true}]};
  assert.equal(checkSelection(exact,chosen,()=>task.budget).counter,1);
  assert.equal(checkSelection(exact,chosen,()=>task.budget+1).overflow,1);
});
