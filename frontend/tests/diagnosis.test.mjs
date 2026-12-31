
import test from 'node:test';
import assert from 'node:assert/strict';
import {StoreData,StoreDiagnosis} from '../store.mjs';

const {demo,readCSV,exportCSV,day}=StoreData;
const {run,affected}=StoreDiagnosis;
const header='日期,成交件数,门店ID,商品SKU,商品名称';
const csv=(a=20,b=10,name='商品')=>[header,...Array.from({length:14},(_,i)=>
  [day('2026-12-21',i),i<7?a:b,'店铺A','测试1',name].join(','))].join('\r\n');

test('M1 reconciles the entire store with non-overlapping cohorts',()=>{
  const r=run(demo());
  assert.deepEqual([r.base,r.current,r.loss,r.offset],[10000,7000,3000,300]);
  assert.deepEqual(r.groups.map(g=>[g.items.length,g.loss,g.onset]),[[20,2200,'2026-06-10'],[5,1100,'2026-06-10']]);
  assert.equal(new Set(r.groups.flatMap(g=>g.items.map(p=>p.id))).size,25);
  assert.equal(r.items.filter(p=>p.fixed).length,20);
  assert.equal(r.items.filter(p=>p.single).length,22);
  assert.equal(r.flagged.filter(p=>p.collective&&!p.single).length,3);
  assert.equal(r.groups.reduce((sum,g)=>sum+g.loss,0)-r.offset,r.loss);
  assert.deepEqual(r.dates,Array.from({length:7},(_,i)=>day('2026-06-08',i)));
});

test('M1 aligns the same weekdays, including across years, without treating a zero base as a drop',()=>{
  const data=readCSV(csv());
  const r=run(data,{span:3});
  assert.deepEqual(r.comparison,['2026-12-25','2026-12-26','2026-12-27']);
  assert.deepEqual(r.dates,['2027-01-01','2027-01-02','2027-01-03']);
  assert.deepEqual([r.base,r.current],[60,30]);
  for(const [a,b] of [[0,0],[10,10],[0,12],[8,10]]) {
    const quiet=run(readCSV(csv(a,b)));
    assert.equal(quiet.flagged.length,0);
    assert.equal(quiet.schedule.nodes.length,0);
    assert.equal(quiet.review.ranked.length,0);
    if(!a)assert.equal(quiet.fall,null);
  }
  const stopped=run(readCSV(csv(25,0)));
  assert.equal(stopped.fall,1);
  assert.equal(stopped.review.stop,'缺少可核验的经营指标');
  assert.equal(stopped.review.spent,0);
  assert.equal(stopped.schedule.nodes.length,2);
  assert.match(stopped.context.kept[0].full,/库存记录不全/);
});

test('M2 uses the same jobs for dispatch comparisons, never runs a dependent early and isolates recovery',()=>{
  for(const slots of [1,3,6]) {
    const s=run(demo(),{slots}).schedule;
    assert.equal(s.baseline,75);assert.equal(s.nodes.length,52);
    const ids=s.nodes.map(n=>n.id).sort();
    for(const policy of [s,s.fifo]) {
      assert.deepEqual(policy.rounds.flat().map(n=>n.id).sort(),ids);
      const done=new Set();
      for(const batch of policy.rounds) {
        assert.ok(batch.length<=slots);
        assert.ok(batch.every(n=>n.deps.every(k=>done.has(k))));
        for(const n of batch)done.add(n.id);
      }
    }
    if(slots===3)assert.deepEqual([s.fifo.first,s.first,s.fifo.rounds.length,s.rounds.length],[10,2,18,18]);
    if(slots===6)assert.deepEqual([s.fifo.rounds.length,s.rounds.length],[9,10]);
    const warehouse=s.nodes.find(n=>n.label==='读取仓库快照');
    assert.equal(affected(s,warehouse.id).length,6);
    const campaign=s.nodes.find(n=>n.label==='读取活动快照');
    assert.equal(affected(s,campaign.id).length,21);
    assert.deepEqual(affected(s,'sku/SKU-1002').map(n=>n.id),['sku/SKU-1002','compare/SKU-1002']);
    assert.deepEqual(affected(s,'unavailable'),[]);
  }
});

test('M2 does not share a snapshot between a warehouse and an offer with identical names',()=>{
  const data=demo();
  for(const p of data.products)for(const row of p.rows)if(row.warehouse)row.warehouse='年中满减';
  const r=run(data);
  assert.equal(r.groups.length,2);
  assert.equal(r.schedule.nodes.filter(n=>n.id.startsWith('scope/')).length,2);
});

test('M3 measures actual Unicode lengths, reserves a counterexample and never exceeds its budget',()=>{
  for(const budget of [320,640,1280]) {
    const r=run(demo(),{budget});
    const c=r.context;
    assert.equal(c.used,c.kept.reduce((sum,e)=>sum+Array.from(e.body).length+1,0));
    assert.ok(c.used<=budget);
    assert.ok(c.fixed.reduce((sum,e)=>sum+Array.from(e.full).length+1,0)<=budget);
    assert.ok(c.kept.some(e=>e.id==='SKU-1025' && e.counter));
    assert.equal(new Set(c.kept.map(e=>e.id)).size,c.kept.length);
    if(budget===640)assert.deepEqual([c.fixed.length,c.kept.length,c.used],[8,25,614]);
  }
});

test('M4 source links are grounded, late events are penalized, imported notes never acquire model weight',()=>{
  const data=demo(),r=run(data);
  const stock=r.review.initial.find(c=>c.key==='stock');
  assert.equal(stock.late,true);
  assert.equal(stock.supported,false);
  assert.equal(stock.score,40);
  assert.equal(stock.date,'2026-06-11');
  assert.equal(stock.text.length,2);
  assert.equal(r.review.initial.filter(c=>c.text.length>0).length,2);
  for(const c of r.review.ranked)for(const e of c.text) {
    assert.ok(c.group.items.some(p=>p.id===e.id && p.live.includes(e.text)));
  }
  const imported=run(readCSV(exportCSV(data)));
  assert.deepEqual([imported.base,imported.current,imported.groups.length],[10000,7000,2]);
  assert.ok(imported.review.ranked.every(c=>c.weight===0&&c.text.length===0));
});

test('M5 stops at budget, rechecks time after one read, and rejects absent or conflicting dates',()=>{
  const data=demo();
  const zero=run(data,{limit:0}).review;
  assert.equal(zero.spent,0);
  assert.equal(zero.ranked.find(c=>c.key==='coupon').date,'');
  assert.equal(zero.remaining.length,1);
  const normal=run(data,{limit:2}).review;
  assert.deepEqual([normal.spent,normal.remaining.length],[1,0]);
  assert.equal(normal.trace[0].before.supported,false);
  assert.equal(normal.trace[0].after.supported,true);
  assert.equal(normal.trace[0].after.decision,'支持线索');
  const short=run(data,{span:3}).review;
  assert.ok(short.ranked.every(c=>!c.supported && c.atBoundary));
  assert.ok(short.ranked.every(c=>c.decision==='数据不足'));
  data.products[0].rows.at(-1).change='2026-06-11';
  assert.equal(run(data).review.spent,0);
  for(const value of ['','2026-06-21','2026-06-11']) {
    for(const p of data.products)for(const row of p.rows)if(row.offer)row.change=value;
    const v=run(data).review;
    if(value==='2026-06-11'){
      assert.equal(v.trace[0].after.late,true);
      assert.equal(v.trace[0].after.supported,false);
    } else {
      assert.equal(v.spent,0);
      assert.equal(v.remaining.length,1);
    }
  }
});

test('two competing rule gaps share one budget and the larger affected group is checked first',()=>{
  const data=demo();
  for(const p of data.products.slice(15,20))for(const d of p.rows)d.offer='第二活动';
  const one=run(data,{limit:1}).review;
  assert.equal(one.trace[0].group.label,'年中满减');
  assert.deepEqual([one.candidates.length,one.spent,one.remaining.length],[2,1,1]);
  const two=run(data,{limit:2}).review;
  assert.equal(two.spent,2);
  assert.equal(new Set(two.trace.map(q=>q.id)).size,2);
});

test('CSV reader preserves quoted values and rejects missing, mixed or malformed daily records',()=>{
  const raw=csv();
  assert.equal(readCSV(csv(15,8,'"产品, ""轻量""\n版"')).products[0].name,'产品, "轻量"\n版');
  assert.throws(()=>readCSV(raw.replace(',20,',',,')),/缺少成交件数/);
  assert.throws(()=>readCSV(raw.replace('2026-12-21','2026-02-30')),/日期/);
  assert.throws(()=>readCSV(raw.replace('店铺A','别家')),/一家店铺/);
  assert.throws(()=>readCSV(raw.replace('2026-12-22','2026-12-21')),/同一天/);
  assert.throws(()=>readCSV(raw.split('\r\n').slice(0,14).join('\n')),/不完整/);
  assert.throws(()=>readCSV(raw.replace(',20,',',-1,')),/成交件数/);
  assert.throws(()=>readCSV(raw.replace('商品名称','sku_id')),/重复列/);
  assert.throws(()=>run(demo(),{span:14}),/支持范围/);
  assert.throws(()=>run(demo(),{slots:0}),/支持范围/);
});
