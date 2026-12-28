import test from 'node:test';
import assert from 'node:assert/strict';
import {dailyCsvScopes, dailyCaseId, previewDailyCsv, buildDatasetFromDailyCsv} from '../web/daily-csv.js';
import {validateBusinessDataset} from '../src/data/json-tools.ts';

const head='日期,成交件数,门店 ID,商品SKU,备注';
const rows=['2026-02-02,1,01,"x,1",private','2026-02-02,invalid,02,"x,1",unused',
  '2026-02-01,5,01,"x,1","test\nfield"','2026-01-28,3,01,"x,1",old','2026-02-01,7,01,X,extra'];
const csvText=[head,...rows].join('\n');
const windows={baselineWindow:{start:'2026-02-01',end:'2026-02-01'},anomalyWindow:{start:'2026-02-02',end:'2026-02-02'}};
const input={csvText,...windows,storeId:'01',skuId:'x,1',allowMissingMetrics:true,selectedDatesOnly:true,
  sourceUpdatedAt:'2026-02-03T01:00:00Z',fetchedAt:'2026-02-03T02:00:00Z',caseId:'test',sourceName:'report'};

test('R67: exact composite scopes preserve commas, case, leading zeroes and partially declared keys',()=>{
  assert.deepEqual(dailyCsvScopes(csvText),[
    {storeId:'01',skuId:'x,1',rows:3},{storeId:'02',skuId:'x,1',rows:1},{storeId:'01',skuId:'X',rows:1}]);
  assert.deepEqual(dailyCsvScopes('date,units_sold,sku\n2026-02-01,1,x\n2026-02-02,1,X'),
    [{storeId:undefined,skuId:'x',rows:1},{storeId:undefined,skuId:'X',rows:1}]);
  const keys='date,units_sold,storeid,skuid\n2026-02-01,3,a|b,c\n2026-02-01,4,a,b|c';
  assert.equal(dailyCsvScopes(keys).length,2);
  assert.throws(()=>dailyCsvScopes(csvText.replace('02,"x,1"',',"x,1"')),/第 3 行.*门店/);
  assert.throws(()=>dailyCsvScopes(csvText.replace('02,"x,1"','02,"x,\n1"')),/第 3 行.*SKU/);
  assert.throws(()=>dailyCsvScopes(csvText.replace('备注','sku_id')),/重复/);
  assert.throws(()=>dailyCsvScopes(csvText.replace('invalid,02','02')),/第 3 行.*列/);
});
test('R68: reject silent mixing, stale selectors and duplicate days with the original line number',()=>{
  const [scope,bad]=dailyCsvScopes(csvText);
  assert.throws(()=>previewDailyCsv(csvText),/商品|SKU/);
  assert.throws(()=>buildDatasetFromDailyCsv(input),/商品|SKU/);
  assert.throws(()=>previewDailyCsv(csvText,{storeId:'01'}),/选择/);
  assert.throws(()=>previewDailyCsv(csvText,bad),/第 3 行.*units_sold/);
  assert.equal(previewDailyCsv(csvText,scope).days,3);
  assert.throws(()=>previewDailyCsv(csvText+'\n'+rows[0],scope),/第 8 行.*重复/);
  assert.throws(()=>buildDatasetFromDailyCsv({...input,scope,storeId:'02'}),/门店.*不一致/);
  assert.throws(()=>buildDatasetFromDailyCsv({...input,scope,skuId:'X'}),/SKU.*不一致/);
});
test('R69: only selected records affect identity and the canonical server payload',async()=>{
  const scope=dailyCsvScopes(csvText)[0];
  const id=(s:string)=>dailyCaseId(s,'01','x,1',scope,windows);
  const caseId=await id(csvText);
  const alt=[head,...rows.toReversed()].join('\n').replace('invalid','7788').replace('private','changed').replace('28,3','28,8');
  assert.equal(await id(alt),caseId);
  assert.notEqual(await id(csvText.replace('01,5','01,6')),caseId);
  const toDataset=(text:string)=>validateBusinessDataset(buildDatasetFromDailyCsv({...input,caseId,scope,csvText:text}));
  const data=toDataset(csvText);
  assert.deepEqual(data,toDataset(alt));
  assert.equal(data.observations.length,12);
  assert.deepEqual(data.observations.filter(x=>x.metric==='units_sold').map(x=>x.value),[5,1]);
  assert.doesNotMatch(JSON.stringify(data),/private|extra|unused|field|invalid|2026-01-28/);
});
