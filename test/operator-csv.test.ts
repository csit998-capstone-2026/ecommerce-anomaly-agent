import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDatasetFromDailyCsv, previewDailyCsv, dailyCaseId } from '../web/daily-csv.js';
import { validateBusinessDataset } from '../src/data/json-tools.ts';

const rows=Array.from({length:16},(_,i)=>['2026-08-'+String(i+1).padStart(2,'0'),i===1?0:i===2?'':10,'s1','a'].join(','));
const csvText=['日期,成交件数,门店ID,商品SKU',...rows].join('\n');
const args={csvText,sourceName:'offline',caseId:'test',skuId:'a',storeId:'s1',
  baselineWindow:{start:'2026-08-03',end:'2026-08-09'},anomalyWindow:{start:'2026-08-10',end:'2026-08-16'},
  sourceUpdatedAt:'2026-08-17T10:00:00Z',fetchedAt:'2026-08-17T10:00:01Z'};
test('CSV preview reports observed days, excluded days, empty cells, missing columns and zero values separately',()=>{
  const a=previewDailyCsv(csvText);
  assert.equal(a.days,16);assert.equal(a.gaps,0);assert.equal(a.emptyCells,1);
  assert.equal(a.missingMetrics.length,5);
  assert.equal(a.storeId,'s1');assert.equal(a.skuId,'a');
  assert.deepEqual(a.suggestion,{baselineWindow:args.baselineWindow,anomalyWindow:args.anomalyWindow,excluded:2});
  const b=previewDailyCsv(csvText.replace(rows[9]+'\n',''));
  assert.equal(b.gaps,1);assert.equal(b.suggestion,null);
  assert.deepEqual(previewDailyCsv(['日期,成交件数,门店ID,商品SKU',...rows.toReversed()].join('\n')),a);
});
test('minimum CSV and filtering are separate opt-ins and generate explicit missing observations',()=>{
  assert.throws(()=>buildDatasetFromDailyCsv(args),/表头/);
  assert.throws(()=>buildDatasetFromDailyCsv({...args,allowMissingMetrics:true}),/窗口/);
  assert.throws(()=>buildDatasetFromDailyCsv({...args,selectedDatesOnly:true}),/表头/);
  const data=validateBusinessDataset(buildDatasetFromDailyCsv({...args,allowMissingMetrics:true,selectedDatesOnly:true}));
  assert.equal(data.observations.length,14*6);
  assert.equal(data.observations.filter(x=>x.status==='missing').length,14*5+1);
  assert.ok(data.observations.every(x=>x.observedDate>='2026-08-03'));
  assert.throws(()=>buildDatasetFromDailyCsv({...args,allowMissingMetrics:true,selectedDatesOnly:true,
    anomalyWindow:{start:'2029-01-01',end:'2029-01-07'}}),/异常期/);
});
test('cross-SKU, ambiguous aliases, unsafe quantities, missing date and unsupported silent scope changes fail early',()=>{
  assert.throws(()=>previewDailyCsv(csvText.replace('s1,a','s1,b')),/商品|SKU/);
  assert.throws(()=>previewDailyCsv(csvText.replace('s1,a','s2,a')),/店/);
  assert.throws(()=>previewDailyCsv(csvText.replace('门店ID','units_sold')),/重复/);
  assert.throws(()=>previewDailyCsv(csvText.replace('日期','销售日')),/date/);
  assert.throws(()=>previewDailyCsv(csvText.replace(',10,',',9007199254740993,')),/行/);
  assert.throws(()=>buildDatasetFromDailyCsv({...args,skuId:'b',allowMissingMetrics:true,selectedDatesOnly:true}),/SKU/);
  assert.throws(()=>previewDailyCsv(csvText.replace('成交件数','销售额')),/units_sold/);
});
test('stable import identity makes the same tab retry-safe and scopes identical exports to their store and SKU',async()=>{
  const id=await dailyCaseId(csvText,'s1','a');
  assert.equal(id,await dailyCaseId(csvText,'s1','a'));
  assert.notEqual(id,await dailyCaseId(csvText,'s2','a'));
  assert.notEqual(id,await dailyCaseId(csvText,'s1','b'));
  assert.notEqual(id,await dailyCaseId(csvText.replace(',10,',',9,'),'s1','a'));
  assert.match(id,/^csv-[a-f0-9]{32}$/);
});
