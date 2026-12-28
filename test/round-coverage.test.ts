import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as csv from '../web/daily-csv.js';
import {fixtures} from '../scripts/rounds/fixtures.ts';
import {scanStore} from '../scripts/rounds/screen.js';
import {allocateRound} from '../scripts/rounds/allocation.js';
import {coverageDays,compareOmissions} from '../scripts/rounds/coverage.js';
const day=(i:number)=>new Date(Date.UTC(2024,11,22+i)).toISOString().slice(0,10);
const header='门店 ID,商品 SKU,日期,成交件数,促销标记';
const group=(id:string,empty:number[]=[],add=0)=>Array.from({length:14+add},(_,u)=>u-add).filter(i=>!empty.includes(i))
  .map(i=>['一期',id,day(i),i<7?10:0,0].join(','));
const raw=(...parts:string[][])=>[header,...parts.flat()].join('\n');
const check=(text:string)=>coverageDays(text,scanStore(text,csv),csv);
test('S96–100: distinguish common gaps, individual gaps, blank and zero, invalid quantity, line duplication and invalid dates',()=>{
  const odd=group('"A,B"',[1,2],1);
  odd.push(odd.at(-1)!, '一期,"A,B",2026-13-01,2,0');
  odd[1]=odd[1]!.replace('10,0',',0');
  odd[2]=odd[2]!.replace('10,0','-2,0');
  const rest=group('<img src=x>',[1,6,7]);
  const later=group('C',[1]);
  const result=check(raw(odd,rest,later));
  assert.deepEqual(result.shared,[day(1)]);assert.equal(result.unreadable,1);
  assert.equal(result.items.length,2);
  assert.deepEqual(result.items[0],{skuId:'A,B',absent:[day(2)],blank:[day(0)],bad:[day(3)],duplicate:[day(13)],n:4,undated:1});
  assert.deepEqual(result.items[1],{skuId:'<img src=x>',absent:[day(6),day(7)],blank:[],bad:[],duplicate:[],n:2,undated:0});
  assert.deepEqual(check(raw([...rest].reverse(),[...later].reverse(),[...odd].reverse())),result);
});
test('S98–100: known zero and old rows are present; no valid end date yields no guess; one blank never becomes a store-wide missing day',()=>{
  const full=group('F',[],30);
  assert.deepEqual(check(raw(full,group('D'))),{shared:[],items:[],unreadable:0});
  const a=group('F',[0,1]),b=group('E',[0]);b[0]=b[0]!.replace('10,0',',0');
  const r=check(raw(a,b,group('G',[0,1,4,5,9,13])));
  assert.deepEqual(r.shared,[day(0)]);
  assert.deepEqual(r.items[0].absent,[day(1),day(4),day(5),day(9),day(13)]);
  assert.deepEqual(r.items.find(x=>x.skuId==='E').blank,[day(1)]);
  assert.equal(check(raw(['一期,A,wrong,1,0','一期,B,wrong,1,0'])),null);
});
test('S104: the public fortnight calendar is read by the same code as the file picker',async()=>{
  const start=Date.parse('2011-09-05');
  const used=(await readFile('data/uci-replay/daily.csv','utf8')).trim().split('\n').slice(1);
  for(let i=0;i<4;i++){
    const rows=used.map(t=>'UCI,'+t).filter(r=>Math.floor((Date.parse(r.split(',')[2]!)-start)/86400000/14)===i);
    const input=['store_id,sku_id,date,units_sold',...rows].join('\n');
    const a=check(input);
    assert.equal(a.shared.length,2);assert.ok(a.shared.every(x=>new Date(x).getUTCDay()===6));
    assert.equal(scanStore(input,csv).comparable,0);
  }
});
test('S101–102: recent net change can point the opposite way from the initial five days; use only known cells',()=>{
  for(const [id,gone,added,loss5,loss2] of [[237,'SKU09','SKU21',-27,476],[271,'SKU07','SKU15',1023,-66]] as const){
    const {candidates}=scanStore(fixtures('confirmation',id).mixed.text,csv);
    const selection=allocateRound(candidates,3,90);
    const diff=compareOmissions(candidates,selection.ids);
    assert.deepEqual(diff.out,[{skuId:gone,first:loss5,recent:loss2}]);assert.deepEqual(diff.in,[added]);
    assert.deepEqual(compareOmissions(candidates,candidates.slice(0,3).map(x=>x.skuId)),{out:[],in:[]});
  }
  const edge=[0,0,0,0,0,-1,9];
  for(const daily of [edge,[9,0,0,0,0,3,-3],[Number.MAX_SAFE_INTEGER-10,0,0,0,0,2,-1]]){
    const first=daily.slice(0,5).reduce((a,b)=>a+b),recent=daily[5]!+daily[6]!;
    const pool=[{skuId:'A',delta:first+recent,daily},{skuId:'B',delta:7,daily:edge}];
    assert.deepEqual(compareOmissions(pool,['B']).out,[{skuId:'A',first,recent}]);
  }
});

test('S98–99: extra columns that resemble the schema cannot stand in for the actual count, SKU or date',()=>{
  const base=raw(group('a',[4]),group('b'));
  const input=base.split('\n').map((s,i)=>i?'other,wrong,one,'+s:'s ku_id,d ate,units_ sold,'+s).join('\n');
  assert.deepEqual(check(input),check(base));
});

test('S111: both example files consist only of their source period, one public aggregate and one synthetic fortnight',async()=>{
  const raw=(await readFile('data/uci-replay/daily.csv','utf8')).trimEnd().split('\n').slice(1);
  const week=raw.filter(line=>line.split(',')[1]!>='2011-10-03'&&line.split(',')[1]!<='2011-10-16');
  const publicFile=await readFile('examples/uci-gaps.csv','utf8');
  assert.equal(publicFile,['store_id,sku_id,date,units_sold',...week.map(x=>'UCI,'+x)].join('\n')+'\n');
  assert.deepEqual(check(publicFile).shared,['2011-10-08','2011-10-15']);
  assert.equal(check(publicFile).items.length,24);
  const synthetic=await readFile('examples/store-recent.csv','utf8');
  assert.equal(synthetic,fixtures('confirmation',237).mixed.text);
  assert.equal(scanStore(synthetic,csv).total,24);
});
