import { test } from 'node:test';
import assert from 'node:assert/strict';
import { challenge } from '../scripts/operator-corpus.ts';
import { agentCell, gradeCell, agentMethods, scoreTable, encodeReadLog, pairedGroups } from '../scripts/operator-study.ts';

test('operator study separates unsupported guesses, missed explanations, non-events, and a correct defer',()=>{
  const expected={primary:'traffic_decline',later:'stockout'} as const;
  const positive={d:'traffic_decline',l:true,r:'uvs'} as const;
  const cost={units_sold:1,visitors:2,stock_on_hand:3,price:4,paid_orders:5,promotion_active:6};
  const result=gradeCell(positive,expected,cost);
  assert.equal(result.correct,1);
  assert.equal(result.cost,6);
  assert.equal(result.laterHit,1);
  assert.equal(gradeCell({...positive,d:'defer',l:false},expected,cost).missed,1);
  assert.equal(gradeCell({...positive,d:'stockout',l:false},expected,cost).falseStrong,1);
  assert.equal(gradeCell({...positive,d:'normal',l:false},{primary:'defer',later:null},cost).correct,0);
  assert.throws(()=>gradeCell({...positive,d:'defer'},expected,cost));
  assert.throws(()=>gradeCell({...positive,r:'ux'},expected,cost));
  assert.throws(()=>gradeCell({...positive,r:'uvsss'},expected,cost));
  assert.equal(encodeReadLog(['units_sold','visitors','stock_on_hand']),'uvs');
});

test('operator study checks actual reads, caps and deterministic comparisons without providing labels to the agent',async()=>{
  const {input,prices}=challenge('development').next().value!;
  assert.equal(agentMethods.length,23);
  for(const mode of agentMethods){
    const value=await agentCell(input,prices,mode);
    assert.equal(value.d,'normal');
    assert.equal(value.r,'uv');
  }
  assert.throws(()=>scoreTable([]));
});
test('paired uncertainty resamples product means, never individual conditions',()=>{
  const rows=[{profile:1,a:0,b:1},{profile:1,a:0,b:1},{profile:2,a:1,b:0}];
  const diff=pairedGroups(rows,r=>r.a,r=>r.b);
  assert.equal(diff.groups,2);
  assert.equal(diff.delta,0);
  assert.deepEqual(diff.interval,[-1,1]);
});
