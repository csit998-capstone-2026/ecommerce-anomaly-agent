import {test} from 'node:test';
import assert from 'node:assert/strict';
import {exercise,selection} from '../scripts/workbench-study.ts';

test('R452–459: two sessions per version reuse a single run, across a retention boundary and all families',async()=>{
  const cases=await selection();
  assert.deepEqual(cases.map(c=>[c.family,c.items.length]),[['market',1248],['historical',288],['public',60]]);
  const sample=cases.map((c,i)=>({...c,items:i===0?[...c.items.slice(0,14),...c.items.slice(62,64)]:c.items.slice(0,i===1?4:2)}));
  const result=await exercise(sample);
  const {totals:t}=result;
  assert.deepEqual([t.runs,t.replayed,t.shared,t.receipts,t.expired,t.conflicts,t.isolated],
    [22,22,22,44,2,22,88]);
  assert.ok(t.rechecked>=1&&t.repeats>=t.rechecked);
  assert.equal(t.checked+t.screened,t.runs);
  assert.equal(t.pairs,6*t.checked);
  assert.equal(t.pairs,t.none+t.one+t.both);
  assert.ok(t.checked>0&&t.counter>0&&t.reads>t.runs);
  assert.deepEqual(result,await exercise(sample));
  for(const group of result.groups){
    assert.equal(group.batches.length*2,group.totals.runs);
    group.batches.forEach((b:string)=>assert.match(b,/^[0-9a-f]{64}$/));
  }
});

test('R460: mismatched server replies or an incomplete replay must fail the experiment',async t=>{
  const [first]=await selection();
  const mini={...first,items:first.items.slice(0,2)};
  await assert.rejects(exercise([{...mini,items:mini.items.slice(0,1)}]));
  await assert.rejects(exercise([{...mini,items:[mini.items[0],mini.items[0]]}]));
  for(const name of ['question','receipt','read','chart','actualPath','replay','responseId','counter']){
    await t.test(name,async()=>{
      let altered=false;
      const intercept:typeof fetch=async(url,options)=>{
        const response=await fetch(url,options),path=new URL(String(url)).pathname;
        const data=await response.json(),headers=new Headers(response.headers);
        if(name==='question'&&path.endsWith('/messages')){
          data.runId='other';altered=true;
        }else if(name==='receipt'&&path.endsWith('/receipt')){
          data.inputVersion='0'.repeat(64);altered=true;
        }else if(name==='read'&&path.endsWith('/report')){
          data.observations[0].fetchedAt='2000-01-01T00:00:00Z';altered=true;
        }else if(name==='chart'&&data.dashboard){
          data.dashboard.series.pop();altered=true;
        }else if(name==='actualPath'&&data.dashboard){
          // An internally consistent report and dashboard can still misdescribe a physical operation.
          data.readTrail.entries[0].route='scan';altered=true;
        }else if(name==='replay'&&data.replayed===true){
          data.replayed=false;altered=true;
        }else if(name==='responseId'){
          headers.set('x-request-id','11111111-1111-4111-8111-111111111111');altered=true;
        }else if(name==='counter'&&path.endsWith('/operations')){
          data.counts.reads++;altered=true;
        }
        return Response.json(data,{status:response.status,headers});
      };
      await assert.rejects(exercise([mini],intercept));
      assert.ok(altered);
    });
  }
});
