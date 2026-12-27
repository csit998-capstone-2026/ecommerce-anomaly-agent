import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {casesFor} from '../market/generate.ts';
import {twin} from '../revision-pairs/cases.ts';
import {versionOf} from '../../src/runtime/requests.ts';

export function lesson(){
  const sample=casesFor('development',8);
  const data=sample.find(x=>x.truth.scenario==='supplyHidden')!.input;
  const mask=twin(sample,data)!;
  assert.ok(mask.rows.length===6&&mask.rows.every(r=>r.metric==='stock_on_hand'&&r.value===0));
  const input=structuredClone(data);
  const storeId='青岸家居（合成）',skuId='随行杯-06';
  Object.assign(input.diagnosisCase,{storeId,skuId});
  for(const row of input.observations)Object.assign(row,{storeId,skuId});
  const verified=mask.original.observations.filter(x=>x.metric==='stock_on_hand');
  assert.equal(verified.length,28);
  const csv=['门店 ID,商品 SKU,日期,可售库存',
    ...verified.map(x=>[storeId,skuId,x.observedDate,x.value].join(','))].join('\n')+'\n';
  const origin={source:'库存复核日报（合成）',sourceUpdatedAt:'2024-10-24T22:30:00.000Z',fetchedAt:'2024-10-24T23:00:00.000Z'};
  return {input,csv,origin,version:versionOf(input)};
}
export async function checkedLesson(write=false){
  const data=lesson();
  for(const [file,raw] of [['stock-gap.json',JSON.stringify(data.input)+'\n'],['stock-check.csv',data.csv]] as const){
    const path='examples/'+file;
    if(write)await writeFile(path,raw,{flag:'wx'});
    assert.ok(raw===await readFile(path,'utf8'),'Recheck stock lesson '+file);
  }
  return data;
}
if(import.meta.main){
  const flag=process.argv[2];
  assert.ok(flag==='--record'||flag==='--check');
  const {version}=await checkedLesson(flag==='--record');
  console.log('Six missing stock days',version);
}
