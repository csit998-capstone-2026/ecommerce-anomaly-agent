import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execute,signature} from '../scripts/media-observation.ts';
import {validateTrial,parse} from '../scripts/media/inspect.ts';

test('F129/F135: use separate original and current HTTP processes, move, substitute and return only synthetic temporary ledgers',async()=>{
  let text='';
  const stamp=await signature();
  await execute('trial',stamp,async line=>{text+=line});
  const report=validateTrial(parse(text,stamp,'trial'));
  assert.equal(report.requests,40);
  assert.doesNotMatch(text,/127\.0\.0\.1|followup\.sqlite|run-|SKU-|\/tmp|[0-9a-f]{8}-[0-9a-f]{4}-|核对/);
  assert.equal(report.byServer[1].all,2);
  assert.deepEqual(report.byServer[1].matched,[4,2,2,2,2]);
  assert.ok(report.byServer[1].session.reopened>=1);
  assert.ok(report.byServer.every((r:any)=>r.lastEvent==='same'&&r.clean&&r.stopped));
});
test('F130: natural trials require a distinct already-present storage device',async()=>{
  const stamp=await signature();let writes=0;
  await assert.rejects(execute('watch',stamp,async()=>{writes++},process.cwd()),/distinct/);
  assert.equal(writes,0);
});
