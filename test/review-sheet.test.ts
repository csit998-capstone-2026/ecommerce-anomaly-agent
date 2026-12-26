import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewSheet,planSheetFill} from '../web/review-sheet.js';

const run={runId:'run-12345678-abcd-4234-8345-123456789abc',inputVersion:'8'.repeat(64),
 storeId:'=UNTRUSTED()',skuId:'@untrusted',sourceDeclaration:{provenance:'not part of template'},
 supplementPlan:{slots:[
   {metric:'units_sold',observedDate:'2026-01-31'},
   {metric:'units_sold',observedDate:'2026-02-01'},
   {metric:'promotion_active',observedDate:'2026-02-01'},
   {metric:'price',observedDate:'2026-02-01'},
 ]}};
const parts=(d=run)=>reviewSheet(d).trim().split('\r\n');
const add=(s:string,n:string)=>s.replace(',,Q',','+n+',Q');

test('R172–173: controlled CSV with no shop fields can be reordered, shortened or left partly blank. Preserve zeros',()=>{
  const sheet=reviewSheet(run);
  assert.ok(sheet.startsWith('\uFEFF经营日,指标,单位,核对值,'));
  assert.doesNotMatch(sheet,/UNTRUSTED|untrusted|not part/);
  assert.match(sheet,/v-8{64}/);
  const [head,first,second,promo,price]=parts();
  const input=[head,add(promo,'1'),add(price,'3.09'),second,add(first,'0').replace('2026-01-31','2026/1/31')].join('\n');
  const result=planSheetFill(input,run,{});
  assert.equal(result.blanks,1);
  assert.deepEqual(result.fills,{'2026-01-31|units_sold':'0','2026-02-01|price':'3.09','2026-02-01|promotion_active':'1'});
  const selected=[head,add(first,'0010'),add(second,'2')].join('\n');
  assert.deepEqual(planSheetFill(selected,run,{'2026-01-31|units_sold':'10'}),{
    blanks:0,same:1,fills:{'2026-02-01|units_sold':'2'}});
  assert.throws(()=>planSheetFill(selected,run,{'2026-01-31|units_sold':'11'}),/第 2 行.*已有/);
});
test('R173: reject a whole sheet on altered tag, headers, date, row number, foreign field, formula, invalid or repeated data',()=>{
  const [head,first,second,offer,price]=parts(),one=add(first,'10');
  for(const bad of [
    second.replace('2026-02-01','2026-02-30'),second.replace('2026-02-01','02/01/26'),
    second.replace('2026-02-01','2026-01-31'),second.replace('件','元'),
    second.replace('Q02','Q01'),second.replace('Q02','Q00'),second.replace('Q02','Q02x'),
    second.replace(run.runId,'run-other'),second.replace(run.inputVersion,'f'.repeat(64)),
    second.replace('销量','价格'),second+',',first,
    ...['=3+4','+3','1/0','-1','0.01','1e2','9007199254740992','1.00000000000000001','@unsafe'].map(v=>add(second,v)),
    add(offer,'2'),add(price,'9007199254740992'),add(price,'0.'+'0'.repeat(400)+'9'),
  ])assert.throws(()=>planSheetFill([head,one,bad].join('\n'),run,{}),/第 3 行/,bad);
  for(const invalid of [head,head+'\n'+first,head+',备注\n'+one+',xyz','wrong\n'+one]){
    assert.throws(()=>planSheetFill(invalid,run,{}));
  }
  const other={...run,runId:'run-12345678-abcd-4234-8345-123456789abd'};
  assert.throws(()=>planSheetFill(head+'\n'+one,other,{}),/报告/);
  assert.throws(()=>reviewSheet({...run,runId:'=invalid'}));
  assert.throws(()=>reviewSheet({...run,supplementPlan:{slots:[{metric:'constructor',observedDate:'2026-02-01'}]}}));
});
