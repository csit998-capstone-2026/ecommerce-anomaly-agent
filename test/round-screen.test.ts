import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as csv from '../web/daily-csv.js';
import {compareRound,productPairs,scanStore} from '../scripts/rounds/screen.js';

const dates=Array.from({length:14},(_,i)=>new Date(Date.UTC(2024,11,22+i)).toISOString().slice(0,10));
const item=(sku:string,b:number[],a:number[],shop='南店')=>b.concat(a).map((n,i)=>[dates[i],shop,sku,n].join(','));
const pack=(...body:string[][])=>['日期,店铺 ID,商品 SKU,成交件数',...body.flat()].join('\r\n');
const seven=(v:number)=>Array(7).fill(v);
const normal=item('常规',seven(20),seven(21));
const stable=item('持续',seven(20),seven(12));
const spike=item('大单',[...seven(20).slice(0,6),120],seven(20));
const late=item('近期',seven(40),[40,40,40,40,40,1,1]);
const raw=(text:string)=>scanStore(text,csv);
test('S02–S04: show a single shared period, no automatic selection and an inspectable reordering',()=>{
  const result=raw(pack(normal,stable,spike,late));
  assert.equal(result.storeId,'南店');assert.equal(result.total,4);
  assert.equal(result.comparable,4);assert.equal(result.start,'2024-12-22');assert.equal(result.end,'2025-01-04');
  assert.deepEqual(result.windows,{baselineWindow:{start:dates[0],end:dates[6]},anomalyWindow:{start:dates[7],end:dates[13]}});
  assert.deepEqual(result.missing,['paid_orders','visitors','stock_on_hand','price','promotion_active']);
  const list=result.candidates;
  assert.deepEqual(list.map(x=>x.skuId),['大单','近期','持续']);
  assert.deepEqual(list.map(x=>[x.delta,x.support,x.minimum]),[[100,6,0],[78,7,39],[56,7,48]]);
  assert.deepEqual(list[0].influence,{before:dates[6],after:dates[13],delta:100});
  assert.deepEqual([...list].sort(compareRound).map(x=>x.skuId),['持续','近期','大单']);
  assert.deepEqual(list.map(x=>x.skuId),['大单','近期','持续']);
  const alternate=raw(pack(...[late,stable,spike,normal].map(group=>[...group].reverse())));
  assert.deepEqual(alternate.candidates,list);
});
test('S02–S04: CSV agreement including BOM, quoted values and aliases, selection windows and missing days',async()=>{
  const text=await readFile('web/data/multi-product.csv','utf8');
  const s=raw(text);
  assert.equal(s.total,4);assert.equal(s.comparable,3);assert.equal(s.excluded.gaps,1);
  assert.deepEqual(s.candidates.map(x=>x.delta),[294,56]);assert.deepEqual(s.missing,[]);
  const en=pack(stable,normal,item('"a,b"',seven(28),seven(19)))
    .replace('日期,店铺 ID,商品 SKU,成交件数','\ufeffdate,store_id,sku_id,units_sold');
  assert.equal(raw(en).candidates[0].skuId,'a,b');
  const trimmed=raw(pack(stable,normal,item('已停',seven(10),seven(8)).slice(0,-1),
    item('漏报',seven(10),seven(5)).filter((_,i)=>i!==2),item('零基准',seven(0),seven(0)),
    item('重复',seven(3),seven(1)).concat(item('重复',seven(3),seven(1))[0]!),item('当天零',seven(10),seven(0))));
  assert.deepEqual(trimmed.excluded,{earlier:1,gaps:1,zero:1,invalid:1});
  assert.deepEqual(trimmed.candidates.map(x=>x.skuId),['当天零','持续']);
  assert.equal(trimmed.candidates[0].support,7);
  assert.deepEqual(raw(pack(normal,stable,...[item('远期',seven(1),seven(1)).map(s=>s.replace(/^[^,]+/,'2027-11-11'))])).candidates,safeList());
  function safeList(){return raw(pack(stable,normal)).candidates}
});
test('S02–S03: reject blended scopes, malformed windows, missing IDs and oversize text',()=>{
  assert.throws(()=>raw(pack(normal,item('另店',seven(41),seven(12),'北店'))),/同一.*门店|多家门店/);
  assert.throws(()=>raw(pack(stable)),/单品/);
  assert.throws(()=>raw(pack(stable,spike).replaceAll('南店,','').replace('店铺 ID,','')),/门店/);
  assert.throws(()=>raw(pack(stable,spike).replace('商品 SKU','列三')),/商品/);
  assert.throws(()=>raw('贸'.repeat(350000)),/1 MiB/);
  const r=raw(pack(normal.slice(1),stable.slice(-6)));
  assert.equal(r.candidates.length,0);assert.equal(r.comparable,0);
  assert.throws(()=>raw(pack(stable,normal).replace('成交件数','成交')),/表头/);
  assert.throws(()=>scanStore(pack(normal,stable),{...csv,parseCsv:()=>csv.parseCsv(pack(normal,spike))}),/不一致/);
  const noValid=raw(pack([...normal,normal[0]!],[...stable,stable[3]!]));
  assert.equal(noValid.windows,null);assert.equal(noValid.excluded.invalid,2);
});
test('S04/S22: pair removal agrees with direct enumeration, including ties and zero baselines',()=>{
  const total=(values:number[])=>values.reduce((a,b)=>a+BigInt(b),0n);
  let seed=4463;
  const next=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)%420);
  const exact=Number.MAX_SAFE_INTEGER;
  const all=[[seven(0),seven(0)],[[exact-8,0,0,0,0,0,0],seven(1)],[seven(10),seven(9)],
    [[1,0,0,0,0,0,0],seven(0)],[seven(4),seven(40)]];
  for(let i=0;i<300;i++)all.push([seven(0).map(next),seven(0).map(next)]);
  for(const [b,a] of all){
    const p=productPairs(b,a);
    const differences=b!.map((_,i)=>{
      const before=total(b!.filter((_,j)=>j!==i)),after=total(a!.filter((_,j)=>j!==i));
      return {stable:before>0n&&10n*(before-after)>=before,value:Number(before-after)};
    });
    assert.equal(p.minimum,Math.min(...differences.map(d=>d.value)));
    assert.equal(p.support,differences.filter(d=>d.stable).length);
    assert.equal(p.at,differences.findIndex(d=>d.value===p.minimum));
  }
  for(const b of [seven(.2),seven(-1),seven(0).slice(1),seven(exact)])assert.throws(()=>productPairs(b,seven(0)));
});
test('S04: tie breaking retains the original ordering even if file rows are permuted',()=>{
  const r=raw(pack(item('乙',seven(20),seven(13)),item('丙',seven(20),seven(13)),
    item('少',seven(10),seven(3)),item('未达',seven(100),seven(91)),item('边界',seven(100),seven(90))));
  assert.deepEqual(r.candidates.map(c=>c.skuId),['边界','少','丙','乙']);
  assert.deepEqual([...r.candidates].sort(compareRound).map(c=>c.skuId),['边界','少','丙','乙']);
});
