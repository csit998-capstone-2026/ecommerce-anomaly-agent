import {test} from 'node:test';
import assert from 'node:assert/strict';
import {audit} from '../scripts/day-check/audit.ts';
import {observe} from '../scripts/day-check/live.ts';
import {signature} from '../scripts/desk-midnight.ts';

test('F51–F59: three isolated windows, offline rollover and recovery, no unrequested operator action',async()=>{
  const digest=await signature(),lines:string[]=[];
  await observe('controlled',digest,async line=>{lines.push(line)});
  const raw=lines.join('');
  assert.doesNotMatch(raw,/127\.0\.0|保留|skuId|\b[a-f0-9]{8}-[a-f0-9]{4}-/);
  const result=audit(raw,digest,'controlled');
  assert.equal(result.status,'controlled',JSON.stringify(result));
  assert.equal(result.elapsed,null);
  assert.throws(()=>audit(raw,digest,'natural'));
});
