import {test} from 'node:test';
import assert from 'node:assert/strict';
import {csvPriorities} from '../web/daily-csv.js';
import {readFile} from 'node:fs/promises';
const head='日期,成交件数,门店ID,商品SKU';
const week=(sku:string,before:number,after:number,store='store',offset=0)=>Array.from({length:14},(_,i)=>
  ['2026-04-'+String(i+1+offset).padStart(2,'0'),i<7?before:after,store,sku].join(','));
const analyze=(...groups:string[][])=>csvPriorities([head,...groups.flat()].join('\n'));

test('R182/183: a shared closing date, lost-unit priority and deterministic ties across stores',()=>{
  const groups=[week('same',100,65,'Z'),week('same',100,65,'A'),week('few',10,1),week('mid',50,15),
    week('many',1000,895),week('under',1000,901),week('threshold',10,9),week('zero',100,0)];
  for(const list of [groups,groups.toReversed().map(rows=>rows.toReversed())]){
    const result=analyze(...list);
    assert.equal(result.total,8);assert.equal(result.comparable,8);
    assert.equal(result.start,'2026-04-01');assert.equal(result.end,'2026-04-14');
    assert.deepEqual(result.candidates.map(r=>[r.skuId,r.storeId,r.before,r.after,r.delta]),[
      ['many','store',7000,6265,735],['zero','store',700,0,700],['mid','store',350,105,245],
      ['same','A',700,455,245],['same','Z',700,455,245],['few','store',70,7,63],['threshold','store',70,63,7]]);
  }
});
test('R182: no silent zero fill or stale trailing window, invalid groups are counted separately',()=>{
  const incomplete=week('incomplete',100,10,'s',1);incomplete[12]=incomplete[12].replace(',10,',',,');
  const duplicate=week('wrong',10,3,'s',1);duplicate.push(duplicate[0]);
  const broken=week('broken',10,3,'s',1);broken[1]=broken[1].replace(',10,',',bad,');
  const result=analyze(week('older',50,1),week('ref',30,21,'s',1),week('no-base',0,20,'s',1),
    incomplete,duplicate,broken,week('only13',90,81,'s',1).slice(1));
  assert.equal(result.comparable,1);
  assert.deepEqual(result.excluded,{earlier:1,gaps:2,zero:1,invalid:2});
  assert.equal(result.end,'2026-04-15');
  assert.equal(result.candidates[0].skuId,'ref');
  assert.equal(analyze(broken).end,null);
});
test('R183: integer comparison cannot round an almost-trigger to a positive, oversized totals are skipped',()=>{
  const edge=week('exact',600000000000000,540000000000000);
  const below=edge.map(s=>s.replace('exact','near'));
  below[8]=below[8].replace('540000000000000','540000000000001');
  const r=analyze(edge,below,week('huge',Number.MAX_SAFE_INTEGER,1));
  assert.equal(r.candidates.length,1);assert.equal(r.candidates[0].skuId,'exact');
  assert.equal(r.excluded.invalid,1);
});
test('R186: included demonstration has four groups, a priority reversal by volume and one gap',async()=>{
  const sample=await readFile('web/data/multi-product.csv','utf8');
  const result=csvPriorities(sample);
  assert.equal(result.total,4);
  assert.equal(result.excluded.gaps,1);
  assert.deepEqual(result.candidates.map(c=>c.skuId),['青瓷杯-01','旅行杯-02']);
  assert.ok(result.candidates[0].delta>result.candidates[1].delta);
  assert.ok(result.candidates[0].after/result.candidates[0].before>result.candidates[1].after/result.candidates[1].before);
});
