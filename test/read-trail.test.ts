import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createReadTrail} from '../src/runtime/read-telemetry.ts';

test('R392–395: bounded per-job view orders at issuance and freezes on close including pending reads',()=>{
  const a=createReadTrail(),b=createReadTrail();
  const first=a.begin('units_sold','index'),second=a.begin('visitors','scan');
  second('verified',19);second('error',900);
  a.hold('price','request_approval');
  const view=a.snapshot();
  assert.deepEqual(view,{omitted:0,entries:[
    {n:1,metric:'units_sold',route:'index',state:'running',us:null},
    {n:2,metric:'visitors',route:'scan',state:'verified',us:19},
    {n:3,metric:'price',route:null,state:'approval',us:null},
  ]});
  view.entries[1].us=99;
  assert.equal(a.snapshot().entries[1].us,19);
  a.close();a.close();
  first('aborted',800);
  a.begin('paid_orders','adapter')('verified',5);
  a.hold('price','block');
  const final=a.snapshot();
  assert.equal(final.entries.length,3);assert.equal(final.entries[0].state,'unfinished');
  assert.equal(final.entries[0].us,null);
  assert.deepEqual(b.snapshot(),{omitted:0,entries:[]});
});

test('R394: untrusted names and extra detail cannot escape the allowed projection',()=>{
  const a=createReadTrail();
  a.begin('visitors','secret-path' as any)('verified',10);
  a.hold('secret-metric' as any,'block');
  for(let i=0;i<54;i++)a.hold('price','block');
  a.close();
  const visible=a.snapshot();
  assert.doesNotMatch(JSON.stringify(visible),/secret/);
  assert.equal(visible.entries[0].route,'adapter');
  assert.equal(visible.entries.length,32);
  assert.equal(visible.omitted,23);
  assert.ok(visible.entries.slice(1).every(e=>e.state==='blocked'&&e.route===null&&e.us===null));
});
